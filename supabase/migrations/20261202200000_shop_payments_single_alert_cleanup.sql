-- Shop QR payments: one alert per payment, no false "needs review" (2 Dec).
--
-- 1. A payment that is already recorded against an order (or as a direct
--    payment) must not ALSO raise the plain "Payment received on <chain> ·
--    settle it to Arc" alert. That alert only skipped receipts whose
--    order_number was set, but Shop QR / direct payments have no order number
--    by design (20261023020000), so every Shop QR payment on another chain
--    notified twice. The receipt row is still written (it drives Move to Arc);
--    only its alert is skipped when merchant_payments already holds the tx.
--
-- 2. The deposit watcher no longer matches Shop QR orders by amount (see
--    merchant-pay readOpenOrders). The Shop QR orders still open from earlier
--    scans are closed here, and review cards that only listed Shop QR orders
--    as candidates are dismissed. The payments themselves are untouched.
--
-- Nothing is deleted; every row keeps its payments and history.

create or replace function public.merchant_chain_receipts_notify()
returns trigger language plpgsql security definer set search_path = 'public' as $$
declare
  lbl text := public.merchant_chain_label(new.source_chain);
  amt text := '$' || trim(to_char(new.amount, 'FM999999990.00')) || ' USDC';
begin
  if new.order_number is not null then return new; end if;
  -- Already counted as a payment (order, Shop QR or direct): that payment has
  -- its own alert.
  if exists (select 1 from public.merchant_payments p
              where p.source_chain = new.source_chain
                and p.tx_hash = new.tx_hash
                and p.merchant_wallet = new.merchant_wallet) then
    return new;
  end if;
  if new.from_address is null or new.from_address = new.merchant_wallet then
    perform public.merchant_notify(new.merchant_wallet, 'merchant_chain_payment', 'Your USDC arrived on ' || lbl,
      amt || ' · ready to settle to Arc');
  else
    perform public.merchant_notify(new.merchant_wallet, 'merchant_chain_payment', 'Payment received on ' || lbl,
      amt || ' from '
        || case when new.from_address = '0x0000000000000000000000000000000000000000' then 'a bridge'
                else substr(new.from_address, 1, 6) || '…' || right(new.from_address, 4) end
        || ' · settle it to Arc from Business');
  end if;
  return new;
end $$;

-- Close the Shop QR orders nobody paid (open, nothing received). Quiet: no
-- alert goes to anyone for these.
do $do$
begin
  perform set_config('meshport.quiet', '1', true);
  update public.merchant_payment_intents
     set status = 'cancelled', updated_at = now()
   where via = 'shop_qr'
     and direct = false
     and status = 'pending'
     and received_amount = 0;
  perform set_config('meshport.quiet', '', true);
end $do$;

-- Review cards whose candidates were only Shop QR orders: nothing to review.
update public.merchant_unmatched_deposits d
   set status = 'dismissed', updated_at = now()
 where d.status = 'needs_review'
   and d.reason = 'multiple_orders'
   and cardinality(d.candidate_codes) > 0
   and exists (select 1 from unnest(d.candidate_codes) c(code)
                 join public.merchant_payment_intents i on i.code = c.code
                where i.via = 'shop_qr')
   and not exists (select 1 from unnest(d.candidate_codes) c(code)
                     join public.merchant_payment_intents i on i.code = c.code
                    where coalesce(i.via, '') <> 'shop_qr');

-- 3. merchant_record_direct now takes the chain the payment arrived on
--    (default Arc, so business-direct is unchanged). The deposit watcher uses
--    it for a payment on another chain that fits no Charge / Bill order: it is
--    recorded straight away as a Shop payment (marked `direct`), counted in
--    Payments, totals and reports, with ONE alert ("Received on <shop> ·
--    <chain>") - instead of waiting on a leftover Shop QR order to match.
drop function if exists public.merchant_record_direct(text, text, text, numeric, text, timestamptz, boolean);
create or replace function public.merchant_record_direct(p_wallet text, p_tx text, p_from text, p_amount numeric,
  p_screen text default null, p_at timestamptz default null, p_quiet boolean default false,
  p_chain text default 'Arc_Testnet')
returns text language plpgsql security definer set search_path to '' as $function$
declare j jsonb; c record; w text := lower(p_wallet); tx text := lower(p_tx); fr text := lower(p_from); at timestamptz := coalesce(p_at, now());
        chain text := coalesce(nullif(p_chain, ''), 'Arc_Testnet');
begin
  if exists (select 1 from public.merchant_payments p where p.source_chain = chain and p.tx_hash = tx and p.merchant_wallet = w) then
    return 'exists';
  end if;
  if p_quiet then perform set_config('meshport.quiet', '1', true); end if;
  j := public.merchant_open_direct_order(w, p_amount);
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
revoke execute on function public.merchant_record_direct(text, text, text, numeric, text, timestamptz, boolean, text) from anon, authenticated, public;
