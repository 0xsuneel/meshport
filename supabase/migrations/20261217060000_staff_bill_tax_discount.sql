-- A manager's bill keeps its tax, discount and "Bill to" (they were dropped:
-- staff_create_request took no such fields). p_bill carries them; the
-- merchant_payment_intents_before_write trigger checks and works them out,
-- exactly as for the owner's own bill.
drop function if exists public.staff_create_request(uuid, numeric, text, integer, uuid, jsonb, text);

create function public.staff_create_request(p_owner uuid, p_amount numeric, p_note text default null, p_expires_minutes integer default 15, p_store uuid default null, p_items jsonb default null, p_customer text default null, p_bill jsonb default null)
returns public.merchant_payment_intents language plpgsql security definer set search_path = '' as $function$
declare st public.business_staff; r public.merchant_payment_intents; b jsonb := coalesce(p_bill, '{}'::jsonb);
begin
  select * into st from public.business_staff where owner_auth_uid = p_owner and staff_auth_uid = auth.uid() and status = 'active';
  if st.id is null then raise exception 'You are not staff of this business'; end if;
  if not exists (select 1 from public.merchant_applications a where a.auth_uid = p_owner and a.status = 'approved') then
    raise exception 'This business is not approved yet';
  end if;
  if p_amount is null or p_amount < 0.01 or p_amount > 100000 then raise exception 'Enter an amount between $0.01 and $100,000'; end if;
  if st.store_id is not null and p_store is not null and p_store <> st.store_id then raise exception 'You can only take payments for your store'; end if;
  if st.role = 'cashier' and (p_items is not null or p_customer is not null or p_bill is not null or coalesce(p_expires_minutes, 0) not between 1 and 60) then
    raise exception 'Cashiers can take payments at the counter only';
  end if;
  if jsonb_typeof(b) <> 'object' then raise exception 'Invalid bill details'; end if;
  insert into public.merchant_payment_intents (merchant_auth_uid, requested_amount, note, expires_at, store_id, items, customer_username, created_by_staff,
                                               tax_percent, tax_name, tax_inclusive, discount_type, discount_value, bill_to_name, bill_to_contact)
  values (p_owner, p_amount, nullif(trim(coalesce(p_note, '')), ''),
          case when p_expires_minutes is null or p_expires_minutes <= 0 then null else now() + make_interval(mins => p_expires_minutes) end,
          coalesce(p_store, st.store_id), p_items, nullif(trim(coalesce(p_customer, '')), ''), auth.uid(),
          (b->>'tax_percent')::numeric, b->>'tax_name', coalesce((b->>'tax_inclusive')::boolean, false),
          case when b->>'discount_type' in ('percent', 'amount') then b->>'discount_type' end, (b->>'discount_value')::numeric,
          b->>'bill_to_name', b->>'bill_to_contact')
  returning * into r;
  return r;
end $function$;

revoke execute on function public.staff_create_request(uuid, numeric, text, integer, uuid, jsonb, text, jsonb) from anon, public;
grant execute on function public.staff_create_request(uuid, numeric, text, integer, uuid, jsonb, text, jsonb) to authenticated;
