-- Signed-out access to SECURITY DEFINER functions (11 Dec 2026).
--
-- Supabase's advisor listed 49 SECURITY DEFINER functions a signed-out caller
-- (role anon) can run. None of them reads or changes balances, points, wallets
-- or other people's data, but three things are tightened here. Permissions and
-- one function body only: no table or row changes.
--
-- 1. Trigger functions: nobody needs EXECUTE to have a trigger fire (it is
--    checked only when the trigger is created), so public, anon and
--    authenticated lose it.
do $$
declare f record;
begin
  for f in
    select p.oid::regprocedure as sig
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.prosecdef and p.prorettype = 'trigger'::regtype
  loop
    execute format('revoke execute on function %s from public, anon, authenticated', f.sig);
  end loop;
end $$;

-- 2. Functions that only do something for a signed-in caller (they check
--    auth.uid() and return nothing or raise for anon). The app calls each of
--    them only with a session, which anonymous sign-ins also have.
revoke execute on function public.chat_ack_mail(uuid[]) from anon;
revoke execute on function public.chat_peek_mail(integer) from anon;
revoke execute on function public.chat_signal(uuid, text, uuid[]) from anon;
revoke execute on function public.get_and_mark_unnotified_claims(text) from anon;
revoke execute on function public.increment_user_points(text, text, integer) from anon;
revoke execute on function public.mark_claim_notified(uuid) from anon;
revoke execute on function public.p2p_trade_pay_to(uuid) from anon;
-- Three of them also carried a PUBLIC grant, which anon inherits.
revoke execute on function public.get_and_mark_unnotified_claims(text) from public;
revoke execute on function public.increment_user_points(text, text, integer) from public;
revoke execute on function public.mark_claim_notified(uuid) from public;
grant execute on function public.get_and_mark_unnotified_claims(text) to authenticated, service_role;
grant execute on function public.increment_user_points(text, text, integer) to authenticated, service_role;
grant execute on function public.mark_claim_notified(uuid) to authenticated, service_role;

-- 3. Orders opened without a sign-in skip the per-person cap, so one caller
--    could fill a shop's 30 open-order slots and block its real customers.
--    Signed-out orders now hold at most 15 of them. The busiest shop opened at
--    most 9 signed-out orders in any 30 minutes so far.
CREATE OR REPLACE FUNCTION public.shop_open_order(p_username text, p_amount numeric, p_store uuid DEFAULT NULL::uuid, p_note text DEFAULT NULL::text, p_counter uuid DEFAULT NULL::uuid, p_link uuid DEFAULT NULL::uuid, p_payer_name text DEFAULT NULL::text, p_payer_contact text DEFAULT NULL::text)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
  else
    -- Signed out: at most 15 of the shop's open orders (11 Dec 2026).
    if (select count(*) from public.merchant_payment_intents
         where merchant_auth_uid = u.auth_uid and via = 'shop_qr' and opened_by is null
           and status = 'pending' and expires_at > now()) >= 15 then
      raise exception 'This shop has too many open orders right now - try again in a few minutes';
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
