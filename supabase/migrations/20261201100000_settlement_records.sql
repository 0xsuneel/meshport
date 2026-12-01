-- Settle all → one settlement record (Phase 1).
--
-- A business's "Settle all" moves USDC from every network to Arc. Each
-- network is a LEG of one settlement: one ID (STL-YYYYMMDD-XXXX), one
-- total, one status. Legs still land on Arc as separate CCTP mints (the
-- claim worker is unchanged); the record completes when the last leg ends.
--
--   settlements          one row per Settle all
--   settlement_legs      one row per network (planned → sending → sent →
--                        arrived | failed, or skipped with a reason)
--   claims.settlement_id the leg's CCTP claim (set by settlement_leg_update
--                        or, if the claim is filed by hash, by a trigger)
--   merchant_chain_receipts.settlement_id
--                        customer payments the leg moved to Arc
--
-- The app writes only through the two SECURITY DEFINER functions below,
-- which check the caller owns the business wallet. Totals and status are
-- worked out here (settlement_rollup), never trusted from the app.

create table if not exists public.settlements (
  id              uuid primary key default gen_random_uuid(),
  code            text not null unique,
  wallet_address  text not null,
  started_by      uuid,
  status          text not null default 'running' check (status in ('running', 'completed', 'partial', 'failed')),
  expected_total  numeric not null default 0,
  arrived_total   numeric not null default 0,
  fees_total      numeric not null default 0,
  legs_count      integer not null default 0,
  created_at      timestamptz not null default now(),
  finished_at     timestamptz,
  notified_at     timestamptz
);

-- One running settlement per business (double taps, two devices).
create unique index if not exists settlements_one_running on public.settlements (wallet_address) where status = 'running';
create index if not exists settlements_wallet_created on public.settlements (wallet_address, created_at desc);

create table if not exists public.settlement_legs (
  id              uuid primary key default gen_random_uuid(),
  settlement_id   uuid not null references public.settlements (id) on delete cascade,
  source_chain    text not null,
  planned_amount  numeric not null default 0,
  amount          numeric,
  status          text not null default 'planned' check (status in ('planned', 'sending', 'sent', 'arrived', 'failed', 'skipped')),
  reason_code     text,
  reason          text,
  burn_tx_hash    text,
  claim_id        uuid,
  meshport_fee    numeric,
  arrived_amount  numeric,
  arc_tx_hash     text,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  unique (settlement_id, source_chain)
);
create index if not exists settlement_legs_burn on public.settlement_legs (lower(burn_tx_hash)) where burn_tx_hash is not null;
create index if not exists settlement_legs_claim on public.settlement_legs (claim_id) where claim_id is not null;

alter table public.claims add column if not exists settlement_id uuid references public.settlements (id) on delete set null;
alter table public.merchant_chain_receipts add column if not exists settlement_id uuid references public.settlements (id) on delete set null;
create index if not exists claims_settlement on public.claims (settlement_id) where settlement_id is not null;
create index if not exists mcr_settlement on public.merchant_chain_receipts (settlement_id) where settlement_id is not null;

-- ── Who may settle / read a business wallet ─────────────────────────────
-- The signed-in business account, or an approved merchant's own wallet.
create or replace function public.may_settle_wallet(p_wallet text)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select auth.uid() is not null and (
    lower(p_wallet) = any (public.my_business_wallets())
    or exists (select 1 from public.merchant_applications a
                where a.auth_uid = auth.uid() and a.status = 'approved'
                  and lower(a.wallet_address) = lower(p_wallet))
  )
$$;
revoke all on function public.may_settle_wallet(text) from public;
grant execute on function public.may_settle_wallet(text) to authenticated, service_role;

alter table public.settlements enable row level security;
alter table public.settlement_legs enable row level security;
-- Read-only for the app (rows filtered by the policies below); writes go
-- through settlement_start / settlement_leg_update only.
revoke all on public.settlements, public.settlement_legs from anon, authenticated;
grant select on public.settlements, public.settlement_legs to authenticated;
grant all on public.settlements, public.settlement_legs to service_role;

drop policy if exists settlements_select_own on public.settlements;
create policy settlements_select_own on public.settlements for select to authenticated
  using (public.may_settle_wallet(wallet_address)
         or exists (select 1 from public.admin_users x where x.id = (select auth.uid())));
drop policy if exists settlement_legs_select_own on public.settlement_legs;
create policy settlement_legs_select_own on public.settlement_legs for select to authenticated
  using (exists (select 1 from public.settlements s where s.id = settlement_id
                  and (public.may_settle_wallet(s.wallet_address)
                       or exists (select 1 from public.admin_users x where x.id = (select auth.uid())))));
drop policy if exists settlements_service_all on public.settlements;
create policy settlements_service_all on public.settlements for all to service_role using (true) with check (true);
drop policy if exists settlement_legs_service_all on public.settlement_legs;
create policy settlement_legs_service_all on public.settlement_legs for all to service_role using (true) with check (true);

-- ── Totals and status, always from the legs ─────────────────────────────
create or replace function public.settlement_rollup(p_id uuid)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  n_open int; n_arrived int; n_failed int; v_arrived numeric; v_fees numeric;
begin
  select count(*) filter (where status in ('planned', 'sending', 'sent')),
         count(*) filter (where status = 'arrived'),
         count(*) filter (where status = 'failed'),
         coalesce(sum(arrived_amount) filter (where status = 'arrived'), 0),
         coalesce(sum(meshport_fee) filter (where status in ('sent', 'arrived', 'failed')), 0)
    into n_open, n_arrived, n_failed, v_arrived, v_fees
    from public.settlement_legs where settlement_id = p_id;

  update public.settlements set
    arrived_total = v_arrived,
    fees_total    = v_fees,
    status = case when n_open > 0 then 'running'
                  when n_arrived = 0 then 'failed'
                  when n_failed > 0 then 'partial'
                  else 'completed' end,
    finished_at = case when n_open > 0 then null else coalesce(finished_at, now()) end
  where id = p_id;
end
$$;
revoke all on function public.settlement_rollup(uuid) from public;
grant execute on function public.settlement_rollup(uuid) to service_role;

-- A leg left at planned/sending (phone closed or crashed mid-settle) can't
-- hold the business's one running settlement forever: after 15 minutes it
-- is closed as skipped. Its money is re-read from the chain next time, so
-- nothing is settled twice.
create or replace function public.settlement_close_stale(p_wallet text)
returns void
language plpgsql security definer set search_path = ''
as $$
declare r record;
begin
  for r in select id from public.settlements
            where wallet_address = lower(p_wallet) and status = 'running' and created_at < now() - interval '15 minutes'
  loop
    update public.settlement_legs set status = 'skipped', reason_code = 'not_confirmed',
           reason = 'This network wasn''t confirmed as sent. Its balance is checked again next time.', updated_at = now()
     where settlement_id = r.id and status in ('planned', 'sending');
    perform public.settlement_rollup(r.id);
  end loop;
end
$$;
revoke all on function public.settlement_close_stale(text) from public;
grant execute on function public.settlement_close_stale(text) to service_role;

-- ── App: start a settlement ─────────────────────────────────────────────
-- p_legs: [{ "chain": "Base_Sepolia", "amount": 350.0, "skip": null }
--          | { "chain": "...", "amount": 0.4, "skip": { "code": "too_small", "reason": "..." } }]
create or replace function public.settlement_start(p_wallet text, p_legs jsonb)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_wallet text := lower(p_wallet);
  v_id uuid; v_code text; leg jsonb; n int := 0; v_total numeric := 0; v_amt numeric;
  out_legs jsonb := '[]'::jsonb; v_leg_id uuid; v_skip jsonb;
begin
  if not public.may_settle_wallet(v_wallet) then raise exception 'not_allowed' using errcode = '42501'; end if;
  if jsonb_typeof(p_legs) <> 'array' or jsonb_array_length(p_legs) = 0 or jsonb_array_length(p_legs) > 40 then
    raise exception 'bad_legs' using errcode = '22023';
  end if;
  perform public.settlement_close_stale(v_wallet);
  if exists (select 1 from public.settlements where wallet_address = v_wallet and status = 'running') then
    raise exception 'settlement_running' using errcode = 'P0001';
  end if;

  v_code := 'STL-' || to_char(now() at time zone 'utc', 'YYYYMMDD') || '-' || upper(substr(md5(gen_random_uuid()::text), 1, 4));
  insert into public.settlements (code, wallet_address, started_by) values (v_code, v_wallet, auth.uid()) returning id into v_id;

  for leg in select * from jsonb_array_elements(p_legs) loop
    v_amt := greatest(coalesce((leg->>'amount')::numeric, 0), 0);
    v_skip := leg->'skip';
    if coalesce(leg->>'chain', '') = '' or length(leg->>'chain') > 64 then raise exception 'bad_chain' using errcode = '22023'; end if;
    insert into public.settlement_legs (settlement_id, source_chain, planned_amount, status, reason_code, reason)
    values (v_id, leg->>'chain', v_amt,
            case when v_skip is null or jsonb_typeof(v_skip) = 'null' then 'planned' else 'skipped' end,
            left(v_skip->>'code', 40), left(v_skip->>'reason', 240))
    returning id into v_leg_id;
    if v_skip is null or jsonb_typeof(v_skip) = 'null' then v_total := v_total + v_amt; end if;
    n := n + 1;
    out_legs := out_legs || jsonb_build_object('id', v_leg_id, 'chain', leg->>'chain');
  end loop;

  update public.settlements set expected_total = v_total, legs_count = n where id = v_id;
  perform public.settlement_rollup(v_id);
  return jsonb_build_object('id', v_id, 'code', v_code, 'legs', out_legs);
end
$$;
revoke all on function public.settlement_start(text, jsonb) from public;
grant execute on function public.settlement_start(text, jsonb) to authenticated;

-- ── App: a leg moved ────────────────────────────────────────────────────
-- sending: signing / submitting · skipped: never left the chain (reason)
-- sent: burned on its chain (burn hash; claim id when the claim is filed).
create or replace function public.settlement_leg_update(
  p_leg uuid, p_status text, p_burn_hash text default null, p_claim_id uuid default null,
  p_amount numeric default null, p_fee numeric default null, p_reason_code text default null, p_reason text default null)
returns void
language plpgsql security definer set search_path = ''
as $$
declare l record; s record; c_hash text; c_status text; c_arrived numeric; c_amount numeric; c_dest text; c_wallet text; c_chain text;
begin
  select * into l from public.settlement_legs where id = p_leg for update;
  if not found then raise exception 'no_leg' using errcode = 'P0002'; end if;
  select * into s from public.settlements where id = l.settlement_id;
  if not public.may_settle_wallet(s.wallet_address) then raise exception 'not_allowed' using errcode = '42501'; end if;
  if p_status not in ('sending', 'sent', 'skipped') then raise exception 'bad_status' using errcode = '22023'; end if;
  -- Only forward: a sent leg belongs to its claim from here on.
  if l.status not in ('planned', 'sending') then
    if p_status = 'sent' and l.status = 'sent' and l.claim_id is null and p_claim_id is not null then
      null; -- attaching the claim to a leg already marked sent by hash
    else
      return;
    end if;
  end if;

  if p_status = 'sent' then
    if p_burn_hash is null and p_claim_id is null then raise exception 'need_hash' using errcode = '22023'; end if;
    if p_claim_id is not null then
      select wallet_address, source_chain, tx_hash, status, arrived_amount, amount, destination_tx_hash
        into c_wallet, c_chain, c_hash, c_status, c_arrived, c_amount, c_dest from public.claims where id = p_claim_id;
      if not found or c_wallet <> s.wallet_address or c_chain <> l.source_chain then
        raise exception 'claim_mismatch' using errcode = '22023';
      end if;
      update public.claims set settlement_id = s.id where id = p_claim_id and settlement_id is null;
    end if;
    update public.settlement_legs set
      status       = 'sent',
      burn_tx_hash = coalesce(c_hash, left(p_burn_hash, 128), burn_tx_hash),
      claim_id     = coalesce(p_claim_id, claim_id),
      amount       = coalesce(p_amount, amount, planned_amount),
      meshport_fee = coalesce(p_fee, meshport_fee),
      updated_at   = now()
    where id = l.id;
    -- Customer payments on this network received before the settlement started.
    update public.merchant_chain_receipts set settlement_id = s.id
     where merchant_wallet = s.wallet_address and source_chain = l.source_chain
       and settlement_id is null and created_at <= s.created_at;
    -- A claim that already finished (fast networks) closes the leg now.
    if c_status in ('completed', 'failed') then
      update public.settlement_legs set
        status = case when c_status = 'completed' then 'arrived' else 'failed' end,
        arrived_amount = case when c_status = 'completed' then coalesce(c_arrived, c_amount) end,
        arc_tx_hash = c_dest, updated_at = now()
      where id = l.id;
    end if;
  else
    update public.settlement_legs set status = p_status,
      reason_code = case when p_status = 'skipped' then left(p_reason_code, 40) end,
      reason      = case when p_status = 'skipped' then left(p_reason, 240) end,
      updated_at  = now()
    where id = l.id;
  end if;
  perform public.settlement_rollup(s.id);
end
$$;
revoke all on function public.settlement_leg_update(uuid, text, text, uuid, numeric, numeric, text, text) from public;
grant execute on function public.settlement_leg_update(uuid, text, text, uuid, numeric, numeric, text, text) to authenticated;

-- ── Claims → legs ────────────────────────────────────────────────────────
-- A claim filed for a leg's burn (by hash) joins its settlement.
create or replace function public.claims_join_settlement()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare v_leg uuid; v_set uuid;
begin
  if new.settlement_id is null then
    select l.id, l.settlement_id into v_leg, v_set from public.settlement_legs l
      join public.settlements s on s.id = l.settlement_id
     where lower(l.burn_tx_hash) = lower(new.tx_hash) and s.wallet_address = new.wallet_address
     limit 1;
    if v_set is not null then new.settlement_id := v_set; end if;
  end if;
  return new;
end
$$;
drop trigger if exists claims_join_settlement on public.claims;
create trigger claims_join_settlement before insert on public.claims
  for each row execute function public.claims_join_settlement();

-- A settlement claim's progress updates its leg and the totals.
create or replace function public.claims_settlement_sync()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if new.settlement_id is null then return new; end if;
  update public.settlement_legs set
    claim_id = coalesce(claim_id, new.id),
    status = case when new.status = 'completed' then 'arrived'
                  when new.status = 'failed' then 'failed'
                  when status in ('planned', 'sending') then 'sent'
                  else status end,
    arrived_amount = case when new.status = 'completed' then coalesce(new.arrived_amount, new.amount) else arrived_amount end,
    arc_tx_hash = coalesce(new.destination_tx_hash, arc_tx_hash),
    burn_tx_hash = coalesce(burn_tx_hash, new.tx_hash),
    meshport_fee = coalesce(meshport_fee, new.meshport_fee),
    updated_at = now()
  where settlement_id = new.settlement_id
    and (claim_id = new.id or (claim_id is null and lower(burn_tx_hash) = lower(new.tx_hash)));
  perform public.settlement_rollup(new.settlement_id);
  return new;
end
$$;
drop trigger if exists claims_settlement_sync on public.claims;
create trigger claims_settlement_sync after insert or update of status, arrived_amount, destination_tx_hash, settlement_id on public.claims
  for each row execute function public.claims_settlement_sync();

-- Live progress on the sheet.
do $$ begin
  begin alter publication supabase_realtime add table public.settlements; exception when duplicate_object then null; end;
  begin alter publication supabase_realtime add table public.settlement_legs; exception when duplicate_object then null; end;
end $$;

-- Signed-out sessions can't call these (they would be refused anyway).
revoke execute on function public.settlement_start(text, jsonb) from anon;
revoke execute on function public.settlement_leg_update(uuid, text, text, uuid, numeric, numeric, text, text) from anon;
revoke execute on function public.may_settle_wallet(text) from anon;
revoke execute on function public.settlement_rollup(uuid) from anon, authenticated;
revoke execute on function public.settlement_close_stale(text) from anon, authenticated;
