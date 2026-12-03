-- Shop QR payments carry a store and counter, not an order (3 Dec).
--
-- A customer paying a shop from MeshPort (its Shop QR, username or address)
-- used to open a Shop QR order at Review, only so the payment could carry the
-- store and counter, and so the order's 30-minute timer ran. The store and
-- counter are fixed in the QR - they need no order. Now the app just pays; the
-- server verifies the transfer on-chain (merchant-pay `shop_pay`) and records it
-- at once as a direct Shop payment, tagged with the store, counter and note.
--
-- 1. merchant_open_direct_order takes the store, counter and note.
-- 2. merchant_record_direct passes them through.
-- 3. merchant_tag_direct: a payment the background recorder (business-direct)
--    already counted before the tag arrived gets its store and counter now.
--
-- A store or counter that isn't the business's own is ignored (the payment
-- stays on the primary store). Service role only, like the functions they
-- extend.

-- 1. The direct order, now with an optional store / counter / note.
drop function if exists public.merchant_open_direct_order(text, numeric);
create or replace function public.merchant_open_direct_order(p_wallet text, p_amount numeric,
  p_store uuid default null, p_counter uuid default null, p_note text default null)
returns jsonb language plpgsql security definer set search_path to '' as $function$
declare a record; r public.merchant_payment_intents; st uuid; ct uuid; nt text;
begin
  if p_amount is null or p_amount <= 0 or p_amount > 1000000 then return null; end if;
  select m.auth_uid into a from public.merchant_applications m
   where m.wallet_address = lower(p_wallet) and m.status = 'approved' and m.auth_uid is not null
   order by m.created_at desc limit 1;
  if a.auth_uid is null then return null; end if;
  if p_counter is not null then
    select c.id, c.store_id into ct, st from public.business_counters c where c.id = p_counter and c.owner_auth_uid = a.auth_uid;
  end if;
  if st is null and p_store is not null then
    select s.id into st from public.business_stores s where s.id = p_store and s.owner_auth_uid = a.auth_uid;
  end if;
  nt := nullif(left(trim(coalesce(p_note, '')), 140), '');
  perform set_config('meshport.shop_qr', '1', true);
  perform set_config('meshport.direct', '1', true);
  insert into public.merchant_payment_intents (merchant_auth_uid, requested_amount, via, direct, expires_at, store_id, counter_id, note)
  values (a.auth_uid, round(p_amount, 6), 'shop_qr', true, null, st, ct, nt)
  returning * into r;
  perform set_config('meshport.shop_qr', '', true);
  perform set_config('meshport.direct', '', true);
  return to_jsonb(r);
end $function$;
revoke execute on function public.merchant_open_direct_order(text, numeric, uuid, uuid, text) from anon, authenticated, public;

-- 2. The recorder passes them on.
drop function if exists public.merchant_record_direct(text, text, text, numeric, text, timestamptz, boolean, text);
create or replace function public.merchant_record_direct(p_wallet text, p_tx text, p_from text, p_amount numeric,
  p_screen text default null, p_at timestamptz default null, p_quiet boolean default false,
  p_chain text default 'Arc_Testnet', p_store uuid default null, p_counter uuid default null, p_note text default null)
returns text language plpgsql security definer set search_path to '' as $function$
declare j jsonb; c record; w text := lower(p_wallet); tx text := lower(p_tx); fr text := lower(p_from); at timestamptz := coalesce(p_at, now());
        chain text := coalesce(nullif(p_chain, ''), 'Arc_Testnet');
begin
  if exists (select 1 from public.merchant_payments p where p.source_chain = chain and p.tx_hash = tx and p.merchant_wallet = w) then
    return 'exists';
  end if;
  if p_quiet then perform set_config('meshport.quiet', '1', true); end if;
  j := public.merchant_open_direct_order(w, p_amount, p_store, p_counter, p_note);
  if j is null then perform set_config('meshport.quiet', '', true); return 'not_business'; end if;
  if p_at is not null then
    update public.merchant_payment_intents set created_at = at where id = (j->>'id')::uuid;
  end if;
  select u.id::text as id, u.username into c from public.users u where lower(u.wallet_address) = fr limit 1;
  insert into public.merchant_payments (intent_id, merchant_wallet, source_chain, tx_hash, from_address, amount, method, status,
                                        customer_user_id, customer_username, order_number, matched_by, late, screen_flag, arc_tx_hash, created_at)
  values ((j->>'id')::uuid, w, chain, tx, fr, round(p_amount, 6),
          case when chain <> 'Arc_Testnet' then 'external_ub' when c.id is not null then 'arc_direct' else 'external_arc' end,
          'confirmed', c.id, c.username, j->>'order_number', 'watcher', false, p_screen,
          case when chain = 'Arc_Testnet' then tx else null end, at);
  perform public.merchant_intent_recompute((j->>'id')::uuid);
  if p_at is not null then
    update public.merchant_payment_intents set paid_at = at where id = (j->>'id')::uuid and status = 'paid';
  end if;
  perform set_config('meshport.quiet', '', true);
  return 'recorded';
end $function$;
revoke execute on function public.merchant_record_direct(text, text, text, numeric, text, timestamptz, boolean, text, uuid, uuid, text) from anon, authenticated, public;

-- 3. A direct payment counted before its tag arrived: give it the store,
--    counter and note now. false when there is no such direct payment.
create or replace function public.merchant_tag_direct(p_wallet text, p_tx text, p_store uuid default null,
  p_counter uuid default null, p_note text default null)
returns boolean language plpgsql security definer set search_path to '' as $function$
declare i record; st uuid; ct uuid; nt text; w text := lower(p_wallet); tx text := lower(p_tx);
begin
  select n.id, n.merchant_auth_uid into i
    from public.merchant_payments p
    join public.merchant_payment_intents n on n.id = p.intent_id
   where p.source_chain = 'Arc_Testnet' and p.tx_hash = tx and p.merchant_wallet = w and n.direct
   limit 1;
  if i.id is null then return false; end if;
  if p_counter is not null then
    select c.id, c.store_id into ct, st from public.business_counters c where c.id = p_counter and c.owner_auth_uid = i.merchant_auth_uid;
  end if;
  if st is null and p_store is not null then
    select s.id into st from public.business_stores s where s.id = p_store and s.owner_auth_uid = i.merchant_auth_uid;
  end if;
  nt := nullif(left(trim(coalesce(p_note, '')), 140), '');
  update public.merchant_payment_intents
     set store_id = coalesce(st, store_id), counter_id = coalesce(ct, counter_id), note = coalesce(note, nt)
   where id = i.id;
  return true;
end $function$;
revoke execute on function public.merchant_tag_direct(text, text, uuid, uuid, text) from anon, authenticated, public;
