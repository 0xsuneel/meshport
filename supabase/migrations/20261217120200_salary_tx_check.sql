-- Salary (17 Dec 2026): a salary or advance names the transfer that paid it.
-- The hash must look like a transaction and can't be recorded twice, so the
-- same transfer can't count as two payments (or show twice in staff Activity).
create or replace function public.record_salary_payment(p_staff uuid, p_kind text, p_amount numeric, p_from date, p_to date, p_earned numeric, p_overtime numeric, p_advance_deducted numeric, p_summary jsonb, p_tx text)
returns uuid language plpgsql security definer set search_path to '' as $function$
declare s public.business_staff; v_id uuid; biz text;
begin
  select * into s from public.business_staff where owner_auth_uid = auth.uid() and staff_auth_uid = p_staff;
  if s.id is null then raise exception 'Not your staff'; end if;
  if p_kind not in ('salary', 'advance') or coalesce(p_amount, 0) <= 0 then raise exception 'Nothing to record'; end if;
  -- The transfer it was paid with: a real transaction hash, used for one salary or advance only.
  if p_tx is not null and lower(p_tx) !~ '^0x[0-9a-f]{64}$' then raise exception 'Invalid transaction'; end if;
  if p_tx is not null and exists (select 1 from public.business_salary_payments sp where lower(sp.tx_hash) = lower(p_tx)) then
    raise exception 'This transfer is already recorded';
  end if;
  insert into public.business_salary_payments (owner_auth_uid, staff_auth_uid, kind, period_from, period_to, amount, earned, overtime,
    advance_deducted, summary, tx_hash)
  values (auth.uid(), p_staff, p_kind, p_from, p_to, round(p_amount, 6), p_earned, p_overtime, greatest(coalesce(p_advance_deducted, 0), 0),
    coalesce(p_summary, '{}'), p_tx)
  returning id into v_id;
  if p_kind = 'salary' and p_to is not null then
    update public.business_staff set paid_until = greatest(coalesce(paid_until, p_to), p_to) where id = s.id;
  end if;
  -- The staff member's own history (Activity).
  perform public.salary_activity_row(v_id);
  if s.staff_user_id is not null then
    select coalesce(nullif(u.store_name, ''),
      (select m.business_name from public.merchant_applications m where m.auth_uid = auth.uid() and m.status = 'approved' order by m.created_at desc limit 1),
      u.username, 'your employer') into biz
      from public.users u where u.auth_uid = auth.uid() limit 1;
    insert into public.notifications (user_id, type, title, message, read)
    values (s.staff_user_id::text, 'business_salary_paid',
            case when p_kind = 'salary' then 'Salary from ' else 'Advance from ' end || coalesce(biz, 'your employer')
              || ' · $' || trim(to_char(p_amount, 'FM999,999,990.00')),
            case when p_kind = 'salary' and p_from is not null
                 then to_char(p_from, 'FMDD Mon') || ' – ' || to_char(p_to, 'FMDD Mon') || ' · tap to see your slip'
                 when p_kind = 'salary' then 'Tap to see your slip'
                 else 'Taken back from your next salary · tap to see it' end, false);
  end if;
  return v_id;
end $function$;
