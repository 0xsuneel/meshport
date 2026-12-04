-- Security lockdown (4 Dec 2026).
--
-- 1. Tables with "anyone can do anything" policies (USING (true) /
--    WITH CHECK (true) for anon + authenticated): the public app key could
--    read, add, change and delete any row. Each is now scoped to its owner,
--    or left to the server (service_role bypasses RLS) where no client code
--    uses it.
-- 2. accept_p2p_offer_lock / release_p2p_offer_lock trusted every argument:
--    anyone could lock every offer with a made-up trade id, pass a negative
--    amount, or release another trade's lock and oversell an offer. Both
--    now require the caller to be the buyer or seller of a real trade on
--    that offer, for that trade's own amount.
-- 3. relayer_nonce / deposit_scan_cursor were created without RLS here
--    (production already had it on). Locked to the server, and the nonce
--    counter function is no longer callable by clients.
--
-- Safe to run more than once.

-- ── 1. Open tables ──────────────────────────────────────────────────────────

-- transactions / transaction_notes: rows belong to their sender or receiver.
drop policy if exists transactions_open on public.transactions;
drop policy if exists transactions_select_party on public.transactions;
drop policy if exists transactions_insert_sender on public.transactions;
create policy transactions_select_party on public.transactions
  for select using (public.session_may_use_wallet(sender_address) or public.session_may_use_wallet(receiver_address));
create policy transactions_insert_sender on public.transactions
  for insert with check (public.session_may_use_wallet(sender_address));

drop policy if exists tn_open on public.transaction_notes;
drop policy if exists transaction_notes_select_party on public.transaction_notes;
drop policy if exists transaction_notes_insert_sender on public.transaction_notes;
drop policy if exists transaction_notes_update_sender on public.transaction_notes;
create policy transaction_notes_select_party on public.transaction_notes
  for select using (public.session_may_use_wallet(sender_address) or public.session_may_use_wallet(receiver_address));
create policy transaction_notes_insert_sender on public.transaction_notes
  for insert with check (public.session_may_use_wallet(sender_address));
create policy transaction_notes_update_sender on public.transaction_notes
  for update using (public.session_may_use_wallet(sender_address))
  with check (public.session_may_use_wallet(sender_address));

-- bulk_payments: the payer adds and reads their own batches (lib/batchPay);
-- the admin panel counts them; the indexer uses the service role.
drop policy if exists bulk_open on public.bulk_payments;
drop policy if exists bulk_payments_select_own on public.bulk_payments;
drop policy if exists bulk_payments_insert_own on public.bulk_payments;
create policy bulk_payments_select_own on public.bulk_payments
  for select using (
    public.session_may_use_wallet(wallet_address)
    or exists (select 1 from public.admin_users a where a.id = auth.uid())
  );
create policy bulk_payments_insert_own on public.bulk_payments
  for insert with check (public.session_may_use_wallet(wallet_address));

-- No client code uses these: server only.
drop policy if exists mc_open on public.multichain_transactions;
drop policy if exists bridge_sessions_select on public.bridge_sessions;
drop policy if exists bridge_sessions_insert on public.bridge_sessions;
drop policy if exists bridge_sessions_update on public.bridge_sessions;
drop policy if exists bridge_select on public.bridge_sessions;
drop policy if exists bridge_insert on public.bridge_sessions;
drop policy if exists bridge_update on public.bridge_sessions;
drop policy if exists anon_read_own on public.pending_bridges;

-- p2p_ratings: still public to read; only a participant of a completed
-- trade may rate the other side of it, once per trade.
drop policy if exists p2p_ratings_insert_all on public.p2p_ratings;
drop policy if exists p2p_ratings_insert_participant on public.p2p_ratings;
create policy p2p_ratings_insert_participant on public.p2p_ratings
  for insert with check (
    p2p_ratings.rater_id::text = public.p2p_current_user_id()
    and p2p_ratings.rater_id::text <> p2p_ratings.rated_id::text
    and exists (
      select 1 from public.p2p_trades t
      where t.id::text = p2p_ratings.trade_id::text
        and t.status = 'completed'
        and ((t.buyer_id = p2p_ratings.rater_id::text and t.seller_id = p2p_ratings.rated_id::text)
          or (t.seller_id = p2p_ratings.rater_id::text and t.buyer_id = p2p_ratings.rated_id::text))
    )
    and not exists (
      select 1 from public.p2p_ratings r
      where r.trade_id::text = p2p_ratings.trade_id::text and r.rater_id::text = p2p_ratings.rater_id::text
    )
  );

-- ── 2. P2P offer locks ──────────────────────────────────────────────────────

create or replace function public.accept_p2p_offer_lock(p_offer_id uuid, p_trade_id uuid, p_buyer_id uuid, p_amount numeric)
returns table(ok boolean, reason text)
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_offer p2p_offers%rowtype;
  v_trade p2p_trades%rowtype;
  v_me text := public.p2p_current_user_id();
  v_available numeric;
  v_lock_buyer text;
  v_lock_status text;
begin
  if p_amount is null or p_amount <= 0 then
    return query select false, 'Enter an amount above zero.';
    return;
  end if;

  -- The trade must already exist (createTrade inserts it first), be on this
  -- offer, for this buyer and this amount, still new, and the caller must
  -- be one of its two sides.
  select * into v_trade from p2p_trades where id = p_trade_id;
  if not found
     or v_trade.offer_id <> p_offer_id
     or v_trade.buyer_id <> p_buyer_id::text
     or v_trade.amount_usdc <> p_amount
     or v_trade.status not in ('awaiting_seller_confirmation', 'waiting_for_buyer') then
    return query select false, 'This trade could not be found.';
    return;
  end if;
  if v_me is null or (v_me <> v_trade.buyer_id and v_me <> v_trade.seller_id) then
    return query select false, 'This is not your trade.';
    return;
  end if;

  select * into v_offer from p2p_offers where id = p_offer_id for update;
  if not found then
    return query select false, 'Offer no longer exists.';
    return;
  end if;
  if v_offer.status <> 'active' then
    return query select false, 'This offer is no longer active.';
    return;
  end if;

  if v_offer.locked_by_trade_id is not null then
    select buyer_id, status into v_lock_buyer, v_lock_status
    from p2p_trades where id = v_offer.locked_by_trade_id;
    if v_lock_status is not null and v_lock_status not in ('completed', 'cancelled', 'expired') and v_lock_buyer <> p_buyer_id::text then
      return query select false, 'This offer was just accepted by someone else or is no longer available.';
      return;
    end if;
  end if;

  v_available := coalesce(v_offer.total_amount, 0) - v_offer.committed_amount;
  if p_amount > v_available then
    return query select false, format('Only %s USDC of this offer remains available.', v_available);
    return;
  end if;

  update p2p_offers
  set committed_amount = committed_amount + p_amount,
      locked_by_trade_id = p_trade_id,
      locked_at = now()
  where id = p_offer_id;

  return query select true, null::text;
end;
$function$;

create or replace function public.release_p2p_offer_lock(p_offer_id uuid, p_trade_id uuid, p_amount numeric)
returns void
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_offer p2p_offers%rowtype;
  v_trade p2p_trades%rowtype;
  v_me text;
  v_next_trade_id uuid;
begin
  if p_amount is null or p_amount <= 0 then
    raise exception 'Amount must be above zero' using errcode = '22023';
  end if;

  -- Server jobs (service role) may release any lock; anyone else only their
  -- own trade's, and never more than that trade's amount.
  if coalesce(auth.role(), '') <> 'service_role' then
    v_me := public.p2p_current_user_id();
    select * into v_trade from p2p_trades where id = p_trade_id;
    if not found or v_trade.offer_id <> p_offer_id then
      raise exception 'Trade not found' using errcode = '42501';
    end if;
    if v_me is null or (v_me <> v_trade.buyer_id and v_me <> v_trade.seller_id) then
      raise exception 'Not your trade' using errcode = '42501';
    end if;
    if p_amount > v_trade.amount_usdc then
      raise exception 'Amount is more than the trade' using errcode = '22023';
    end if;
  end if;

  select * into v_offer from p2p_offers where id = p_offer_id for update;
  if not found then return; end if;

  -- Only write when the value actually changes: a no-op UPDATE still fires
  -- a realtime event, which made the P2P pages reload in an endless loop.
  update p2p_offers
  set committed_amount = greatest(0, committed_amount - p_amount)
  where id = p_offer_id
    and committed_amount is distinct from greatest(0, committed_amount - p_amount);

  if v_offer.locked_by_trade_id = p_trade_id then
    select id into v_next_trade_id from p2p_trades
    where offer_id = p_offer_id and id <> p_trade_id and status not in ('completed', 'cancelled', 'expired')
    order by created_at asc limit 1;

    update p2p_offers set locked_by_trade_id = v_next_trade_id
    where id = p_offer_id and locked_by_trade_id is distinct from v_next_trade_id;
  end if;
end;
$function$;

revoke execute on function public.accept_p2p_offer_lock(uuid, uuid, uuid, numeric) from public, anon;
revoke execute on function public.release_p2p_offer_lock(uuid, uuid, numeric) from public, anon;
grant execute on function public.accept_p2p_offer_lock(uuid, uuid, uuid, numeric) to authenticated, service_role;
grant execute on function public.release_p2p_offer_lock(uuid, uuid, numeric) to authenticated, service_role;

-- ── 3. Server-only tables ───────────────────────────────────────────────────

alter table if exists public.relayer_nonce enable row level security;
alter table if exists public.deposit_scan_cursor enable row level security;
revoke all on public.relayer_nonce from anon, authenticated;
revoke all on public.deposit_scan_cursor from anon, authenticated;

do $$
begin
  if to_regprocedure('public.get_and_increment_relayer_nonce(text, bigint)') is not null then
    execute 'alter function public.get_and_increment_relayer_nonce(text, bigint) set search_path = public';
    execute 'revoke execute on function public.get_and_increment_relayer_nonce(text, bigint) from public, anon, authenticated';
    execute 'grant execute on function public.get_and_increment_relayer_nonce(text, bigint) to service_role';
  end if;
end $$;
