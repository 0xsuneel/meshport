-- merchant_tag_direct works on any chain (3 Dec).
--
-- A payment from another chain that the background watcher counted before the
-- payer's page recorded it (merchant-pay shop_pay_external) stayed on the
-- primary store. The tag now names the chain, so it gets its store, counter
-- and note too. Service role only, as before.
drop function if exists public.merchant_tag_direct(text, text, uuid, uuid, text);
create or replace function public.merchant_tag_direct(p_wallet text, p_tx text, p_store uuid default null,
  p_counter uuid default null, p_note text default null, p_chain text default 'Arc_Testnet')
returns boolean language plpgsql security definer set search_path to '' as $function$
declare i record; st uuid; ct uuid; nt text; w text := lower(p_wallet); tx text := lower(p_tx);
        chain text := coalesce(nullif(p_chain, ''), 'Arc_Testnet');
begin
  select n.id, n.merchant_auth_uid into i
    from public.merchant_payments p
    join public.merchant_payment_intents n on n.id = p.intent_id
   where p.source_chain = chain and p.tx_hash = tx and p.merchant_wallet = w and n.direct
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
revoke execute on function public.merchant_tag_direct(text, text, uuid, uuid, text, text) from anon, authenticated, public;
