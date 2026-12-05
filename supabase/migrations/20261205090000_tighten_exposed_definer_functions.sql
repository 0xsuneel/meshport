-- Exposed SECURITY DEFINER functions, follow-up review (5 Dec 2026).
--
-- Every SECURITY DEFINER function clients can call was read. Most check the
-- caller (auth.uid(), my_user_ids(), reward_me(), may_settle_wallet()...)
-- or return only public data. These four did not:
--
-- 1. shop_open_order: p_link was never checked against the shop, so an
--    order at shop A could carry shop B's single-use pay link; once paid,
--    B's link read as "already paid" and stopped working.
-- 2. admin_transaction_count: any session could read the platform's
--    transaction totals. Admins and the server only now (returns null
--    for anyone else).
-- 3. p2p_fx_refresh: anyone could make the database call the exchange-rate
--    API. Only pg_cron runs it.
-- 4. chat_mail_is_mine: takes the caller's user ids as an argument, so it
--    could test who chats with whom. Only chat_peek_mail / chat_ack_mail
--    (SECURITY DEFINER, run as the owner) use it.
--
-- Safe to run more than once.

-- ── 1. shop_open_order: the pay link must be this shop's ────────────────────

create or replace function public.shop_open_order(p_username text, p_amount numeric, p_store uuid default null::uuid, p_note text default null::text, p_counter uuid default null::uuid, p_link uuid default null::uuid, p_payer_name text default null::text, p_payer_contact text default null::text)
returns text
language plpgsql
security definer
set search_path to ''
as $function$
declare u record; ok boolean; st uuid; ct uuid; r public.merchant_payment_intents; me uuid := auth.uid();
        amt numeric; nt text; existing text;
begin
  if p_amount is null or p_amount < 0.01 or p_amount > 100000 then raise exception 'Enter an amount between $0.01 and $100,000'; end if;
  amt := round(p_amount, 6);
  nt := nullif(left(trim(coalesce(p_note, '')), 140), '');
  select auth_uid, account_type, shop_min_amount, shop_max_amount into u from public.users
   where lower(username) = lower(regexp_replace(trim(coalesce(p_username, '')), '\.arc$', '')) limit 1;
  if u.auth_uid is null then raise exception 'Shop not found'; end if;
  ok := exists (select 1 from public.merchant_applications where auth_uid = u.auth_uid and status = 'approved');
  if not ok then raise exception 'Shop not found'; end if;
  -- A pay link must belong to this shop (5 Dec 2026).
  if p_link is not null and not exists (
       select 1 from public.business_pay_links l where l.id = p_link and l.owner_auth_uid = u.auth_uid) then
    raise exception 'Link not found';
  end if;
  if p_link is null and u.shop_min_amount is not null and p_amount < u.shop_min_amount then
    raise exception 'The smallest payment here is $%', to_char(u.shop_min_amount, 'FM999,999,990.00');
  end if;
  if p_link is null and u.shop_max_amount is not null and p_amount > u.shop_max_amount then
    raise exception 'The largest payment here is $%', to_char(u.shop_max_amount, 'FM999,999,990.00');
  end if;
  if p_counter is not null then
    select c.id, c.store_id into ct, st from public.business_counters c where c.id = p_counter and c.owner_auth_uid = u.auth_uid;
  end if;
  if st is null and p_store is not null then
    select id into st from public.business_stores where id = p_store and owner_auth_uid = u.auth_uid;
  end if;

  if me is not null then
    select code into existing from public.merchant_payment_intents
     where merchant_auth_uid = u.auth_uid and via = 'shop_qr' and opened_by = me
       and status = 'pending' and received_amount = 0 and expires_at > now() + interval '5 minutes'
       and requested_amount = amt and store_id is not distinct from st and note is not distinct from nt
       and counter_id is not distinct from ct and link_id is not distinct from p_link
     order by created_at desc limit 1;
    if existing is not null then return existing; end if;
    if (select count(*) from public.merchant_payment_intents
         where merchant_auth_uid = u.auth_uid and via = 'shop_qr' and opened_by = me
           and created_at > now() - interval '10 minutes') >= 5 then
      raise exception 'Too many orders from you right now - try again in a few minutes';
    end if;
  end if;
  if (select count(*) from public.merchant_payment_intents
       where merchant_auth_uid = u.auth_uid and via = 'shop_qr' and status = 'pending'
         and expires_at > now() and requested_amount = amt) >= 5 then
    raise exception 'Too many open orders for this amount right now - try again in a few minutes';
  end if;
  if (select count(*) from public.merchant_payment_intents
       where merchant_auth_uid = u.auth_uid and via = 'shop_qr' and status = 'pending' and expires_at > now()) >= 30 then
    raise exception 'This shop has too many open orders right now - try again in a few minutes';
  end if;
  if (select count(*) from public.merchant_payment_intents
       where merchant_auth_uid = u.auth_uid and via = 'shop_qr' and created_at > now() - interval '10 minutes') >= 200 then
    raise exception 'Too many orders right now - try again in a minute';
  end if;

  perform set_config('meshport.shop_qr', '1', true);
  insert into public.merchant_payment_intents (merchant_auth_uid, requested_amount, note, expires_at, store_id, via, opened_by,
                                               counter_id, link_id, payer_name, payer_contact)
  values (u.auth_uid, amt, nt, now() + interval '30 minutes', st, 'shop_qr', me, ct, p_link,
          nullif(left(trim(coalesce(p_payer_name, '')), 80), ''), nullif(left(trim(coalesce(p_payer_contact, '')), 120), ''))
  returning * into r;
  perform set_config('meshport.shop_qr', '', true);
  return r.code;
end $function$;

-- ── 2. admin_transaction_count: admins and the server only ──────────────────

create or replace function public.admin_transaction_count(since_ts timestamp with time zone default null::timestamp with time zone)
returns bigint
language sql
stable
security definer
set search_path to 'public'
as $function$
  select case when coalesce(auth.role(), '') = 'service_role'
                or exists (select 1 from public.admin_users a where a.id = auth.uid())
  then (
    select count(distinct dedup_key) from (
      select case
               when activity_type in ('send', 'receive') then
                 case when tx_hash like 'send_%' then substring(tx_hash from 6)
                      when tx_hash like 'recv_%' then substring(tx_hash from 6)
                      else tx_hash end
               else id::text
             end as dedup_key
      from public.activity
      where since_ts is null or created_at >= since_ts
    ) t
  ) end
$function$;

-- ── 3 / 4. Not for clients ──────────────────────────────────────────────────

revoke execute on function public.p2p_fx_refresh() from public, anon, authenticated;
revoke execute on function public.chat_mail_is_mine(public.messages, uuid[]) from public, anon, authenticated;
