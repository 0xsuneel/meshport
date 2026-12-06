-- Staff (6 Dec 2026):
--  · Join by QR - the owner shows a short-lived code; a MeshPort user scans
--    it and asks to join (status 'requested'); the owner approves or not.
--  · How far back staff see payments - per staff member: today, 7 days,
--    30 days or all time (see_days; null keeps the old rule: cashiers see
--    today, managers everything).

-- ── How far back ────────────────────────────────────────────────────────
alter table public.business_staff add column if not exists see_days smallint;
do $$ begin
  alter table public.business_staff add constraint business_staff_see_days_chk check (see_days is null or see_days in (0, 1, 7, 30));
exception when duplicate_object then null; end $$;

-- When a staff member's payments start: 0 = all time; 1 = today; n = the last n days (in the business's time zone).
create or replace function public.staff_history_start(p_owner uuid, p_role text, p_days smallint)
returns timestamptz language plpgsql stable security definer set search_path to '' as $function$
declare d int := coalesce(p_days, case when p_role = 'manager' then 0 else 1 end); tz text := public.business_tz(p_owner);
begin
  if d <= 0 then return '-infinity'::timestamptz; end if;
  return (date_trunc('day', now() at time zone tz) - make_interval(days => d - 1)) at time zone tz;
end $function$;
revoke execute on function public.staff_history_start(uuid, text, smallint) from anon, authenticated, public;

create or replace function public.staff_payments(p_owner uuid, p_limit integer default 100)
 returns table(id uuid, intent_id uuid, source_chain text, tx_hash text, from_address text, amount numeric, status text, customer_username text, order_number text, created_at timestamp with time zone, store_id uuid, late boolean, screen_flag text)
 language plpgsql stable security definer set search_path to '' as $function$
declare st public.business_staff; since timestamptz;
begin
  select * into st from public.business_staff b
   where b.owner_auth_uid = p_owner and b.staff_auth_uid = auth.uid() and b.status = 'active';
  if st.id is null then raise exception 'You are not staff of this business'; end if;
  if not exists (select 1 from public.merchant_applications a where a.auth_uid = p_owner and a.status = 'approved') then
    raise exception 'This business is not approved yet';
  end if;
  since := public.staff_history_start(p_owner, st.role, st.see_days);
  return query
    select p.id, p.intent_id, p.source_chain, p.tx_hash, p.from_address, p.amount, p.status, p.customer_username, p.order_number, p.created_at, i.store_id,
           p.late, p.screen_flag
      from public.merchant_payments p join public.merchant_payment_intents i on i.id = p.intent_id
     where i.merchant_auth_uid = p_owner
       and public.staff_store_match(p_owner, st.store_id, i.store_id)
       and p.created_at >= since
     order by p.created_at desc limit least(greatest(p_limit, 1), 500);
end $function$;

create or replace function public.staff_refunds(p_owner uuid)
 returns table(id uuid, payment_id uuid, receipt_id uuid, amount numeric, reason text, tx_hash text, created_at timestamp with time zone, refund_chain text, route text)
 language plpgsql stable security definer set search_path to '' as $function$
declare st public.business_staff; since timestamptz;
begin
  select * into st from public.business_staff b
   where b.owner_auth_uid = p_owner and b.staff_auth_uid = auth.uid() and b.status = 'active';
  if st.id is null then raise exception 'You are not staff of this business'; end if;
  if st.role <> 'manager' then raise exception 'Statements are for managers'; end if;
  since := public.staff_history_start(p_owner, st.role, st.see_days);
  return query
    select r.id, r.payment_id, r.receipt_id, r.amount, r.reason, r.tx_hash, r.created_at, r.refund_chain, r.route
      from public.merchant_refunds r join public.merchant_payment_intents i on i.id = r.intent_id
     where r.merchant_auth_uid = p_owner
       and public.staff_store_match(p_owner, st.store_id, i.store_id)
       and r.created_at >= since
     order by r.created_at desc limit 1000;
end $function$;

-- ── Join by QR ──────────────────────────────────────────────────────────
alter table public.business_staff drop constraint if exists business_staff_status_check;
alter table public.business_staff add constraint business_staff_status_check check (status in ('invited', 'active', 'requested'));

create table if not exists public.business_staff_join_codes (
  code            text primary key,
  owner_auth_uid  uuid not null,
  role            text not null check (role in ('cashier', 'manager')),
  store_id        uuid references public.business_stores(id) on delete cascade,
  expires_at      timestamptz not null,
  created_at      timestamptz not null default now()
);
create index if not exists business_staff_join_codes_owner_idx on public.business_staff_join_codes (owner_auth_uid);
alter table public.business_staff_join_codes enable row level security;  -- read and written only by the functions below

-- The owner's join code (valid 10 minutes). A new one replaces the old.
create or replace function public.business_staff_join_code(p_role text, p_store uuid default null)
returns jsonb language plpgsql security definer set search_path to '' as $function$
declare c text; exp timestamptz := now() + interval '10 minutes';
begin
  if auth.uid() is null then raise exception 'Sign in again'; end if;
  if not exists (select 1 from public.users u where u.auth_uid = auth.uid() and u.account_type = 'business')
     and not exists (select 1 from public.merchant_applications m where m.auth_uid = auth.uid() and m.status = 'approved') then
    raise exception 'Only business accounts can add staff';
  end if;
  if p_role not in ('cashier', 'manager') then raise exception 'Pick a role'; end if;
  if p_store is not null and not exists (select 1 from public.business_stores s where s.id = p_store and s.owner_auth_uid = auth.uid()) then
    raise exception 'Unknown store';
  end if;
  delete from public.business_staff_join_codes where owner_auth_uid = auth.uid() or expires_at < now() - interval '1 day';
  c := substr(replace(gen_random_uuid()::text, '-', ''), 1, 12);
  insert into public.business_staff_join_codes (code, owner_auth_uid, role, store_id, expires_at)
  values (c, auth.uid(), p_role, p_store, exp);
  return jsonb_build_object('code', c, 'expiresAt', exp);
end $function$;

-- Someone scanned the code: ask to join (the owner approves).
create or replace function public.business_staff_request_join(p_code text)
returns jsonb language plpgsql security definer set search_path to '' as $function$
declare j public.business_staff_join_codes; me record; shop text; owner_id uuid; cur public.business_staff;
begin
  if auth.uid() is null then raise exception 'Sign in first'; end if;
  select * into j from public.business_staff_join_codes where code = lower(trim(coalesce(p_code, '')));
  if j.code is null then raise exception 'This code is not valid. Ask for a new one.'; end if;
  if j.expires_at < now() then raise exception 'This code has expired. Ask for a new one.'; end if;
  if j.owner_auth_uid = auth.uid() then raise exception 'This is your own business'; end if;
  select u.id, u.username into me from public.users u where u.auth_uid = auth.uid() limit 1;
  if me.username is null then raise exception 'Pick a username first'; end if;
  select u.id, coalesce(nullif(u.store_name, ''), (select m.business_name from public.merchant_applications m where m.auth_uid = u.auth_uid and m.status = 'approved' order by m.created_at desc limit 1), u.username)
    into owner_id, shop from public.users u where u.auth_uid = j.owner_auth_uid limit 1;
  select * into cur from public.business_staff b where b.owner_auth_uid = j.owner_auth_uid and b.staff_auth_uid = auth.uid();
  if cur.status = 'active' then raise exception 'You already work at %', shop; end if;
  if cur.status = 'invited' then raise exception '% already invited you. Open Business to accept.', shop; end if;
  if cur.id is null then
    insert into public.business_staff (owner_auth_uid, staff_auth_uid, staff_user_id, staff_username, role, store_id, status)
    values (j.owner_auth_uid, auth.uid(), me.id::text, me.username, j.role, j.store_id, 'requested');
  else
    update public.business_staff set role = j.role, store_id = j.store_id where id = cur.id;
  end if;
  if owner_id is not null then
    insert into public.notifications (user_id, type, title, message, read)
    values (owner_id::text, 'business_staff_join_request', me.username || '.arc wants to join your staff',
            'As a ' || j.role || '. Open Staff to approve.', false);
  end if;
  return jsonb_build_object('shop', shop, 'role', j.role);
end $function$;

-- The owner lets a person who asked to join in.
create or replace function public.business_staff_approve(p_id uuid)
returns public.business_staff language plpgsql security definer set search_path to '' as $function$
declare r public.business_staff; shop text;
begin
  update public.business_staff set status = 'active', accepted_at = now()
   where id = p_id and owner_auth_uid = auth.uid() and status = 'requested' returning * into r;
  if r.id is null then raise exception 'Request not found'; end if;
  select coalesce(nullif(u.store_name, ''), u.username) into shop from public.users u where u.auth_uid = r.owner_auth_uid limit 1;
  insert into public.notifications (user_id, type, title, message, read)
  values (r.staff_user_id, 'business_staff_approved', 'You''re on the team at ' || coalesce(shop, 'the business'),
          'You joined as a ' || r.role || '. Open Business to start work.', false);
  return r;
end $function$;

revoke execute on function public.business_staff_join_code(text, uuid) from anon, public;
revoke execute on function public.business_staff_request_join(text) from anon, public;
revoke execute on function public.business_staff_approve(uuid) from anon, public;
grant execute on function public.business_staff_join_code(text, uuid) to authenticated;
grant execute on function public.business_staff_request_join(text) to authenticated;
grant execute on function public.business_staff_approve(uuid) to authenticated;

-- Accepting is for invites only: someone who asked to join waits for the owner.
create or replace function public.business_staff_accept(p_id uuid)
returns public.business_staff language plpgsql security definer set search_path to '' as $function$
declare r public.business_staff;
begin
  update public.business_staff set status = 'active', accepted_at = now()
   where id = p_id and staff_auth_uid = auth.uid() and status = 'invited' returning * into r;
  if r.id is null then raise exception 'Invite not found'; end if;
  return r;
end $function$;

-- Invites are accepted by the invited person; join requests by the owner.
-- Nobody turns an existing row into a request.
create or replace function public.business_staff_guard()
returns trigger language plpgsql set search_path to '' as $function$
begin
  if coalesce(current_setting('meshport.merchant_relink', true), '') = 'on' then return new; end if;
  if new.owner_auth_uid <> old.owner_auth_uid or new.staff_auth_uid <> old.staff_auth_uid then
    raise exception 'Invite the new person instead';
  end if;
  if new.status = 'requested' and old.status <> 'requested' then
    raise exception 'Invite the person instead';
  end if;
  if new.status = 'active' and old.status <> 'active'
     and auth.uid() is distinct from (case when old.status = 'requested' then old.owner_auth_uid else old.staff_auth_uid end) then
    raise exception 'Only the invited person can accept';
  end if;
  return new;
end $function$;

-- Activity log: a join request is logged; a request withdrawn or turned down is not.
create or replace function public.business_log_staff()
returns trigger language plpgsql security definer set search_path to '' as $function$
declare r public.business_staff := coalesce(new, old); act text;
begin
  act := case when tg_op = 'INSERT' then case when new.status = 'requested' then 'staff_join_requested' else 'staff_invited' end
              when tg_op = 'DELETE' then case when old.status = 'requested' then null
                                              when auth.uid() = old.staff_auth_uid then 'staff_left' else 'staff_removed' end
              when new.status = 'active' and old.status <> 'active' then 'staff_joined'
              when new.role is distinct from old.role or new.store_id is distinct from old.store_id then 'staff_role_changed'
              else null end;
  if act is null then return r; end if;
  perform public.business_log_write(r.owner_auth_uid, coalesce(auth.uid(), r.owner_auth_uid), act, r.staff_username || '.arc', null,
    jsonb_strip_nulls(jsonb_build_object('role', r.role, 'old_role', case when tg_op = 'UPDATE' and new.role is distinct from old.role then old.role end, 'store_id', r.store_id)));
  return r;
exception when others then return r;
end $function$;
