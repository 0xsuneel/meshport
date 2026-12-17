-- Staff (17 Dec 2026): a manager's Requests list follows the same "how far
-- back" setting as their payments and refunds (staff_history_start), so a
-- manager limited to 7 or 30 days no longer sees older requests there.
create or replace function public.staff_intents(p_owner uuid, p_limit integer default 200)
returns setof public.merchant_payment_intents
language plpgsql stable security definer set search_path to '' as $function$
declare st public.business_staff; since timestamptz;
begin
  select * into st from public.business_staff b
   where b.owner_auth_uid = p_owner and b.staff_auth_uid = auth.uid() and b.status = 'active';
  if st.id is null then raise exception 'You are not staff of this business'; end if;
  if st.role <> 'manager' then raise exception 'Requests are for managers'; end if;
  since := public.staff_history_start(p_owner, st.role, st.see_days);
  return query
    select i.* from public.merchant_payment_intents i
     where i.merchant_auth_uid = p_owner
       and coalesce(i.personal, false) = false
       and public.staff_store_match(p_owner, st.store_id, i.store_id)
       and i.created_at >= since
     order by i.created_at desc limit least(greatest(p_limit, 1), 500);
end $function$;
revoke all on function public.staff_intents(uuid, integer) from public, anon;
grant execute on function public.staff_intents(uuid, integer) to authenticated;
