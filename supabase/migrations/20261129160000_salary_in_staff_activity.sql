-- A salary or advance a business pays its staff shows in the staff member's
-- own Activity, and the notification names the business.
--
-- The payer's app used to write the staff member's history row itself, but
-- the activity rule only lets a session write its own wallet's rows, so it
-- was refused and staff saw nothing. record_salary_payment (the owner's call
-- after the payment, checked against their own staff) now writes it.
-- Earlier salary payments get their row too.

create or replace function public.salary_activity_row(p_id uuid)
returns void language plpgsql security definer set search_path to '' as $function$
declare sp public.business_salary_payments; staff record; owner record; biz text; label text; tx text;
begin
  select * into sp from public.business_salary_payments where id = p_id;
  if sp.id is null then return; end if;
  select u.id, u.wallet_address into staff from public.users u where u.auth_uid = sp.staff_auth_uid limit 1;
  select u.id, u.wallet_address, u.username, u.store_name into owner from public.users u where u.auth_uid = sp.owner_auth_uid limit 1;
  if staff.wallet_address is null then return; end if;
  biz := coalesce(nullif(owner.store_name, ''),
    (select m.business_name from public.merchant_applications m where m.auth_uid = sp.owner_auth_uid and m.status = 'approved' order by m.created_at desc limit 1),
    owner.username, 'your employer');
  label := case when sp.kind = 'salary' and sp.period_from is not null
                then 'Salary · ' || to_char(sp.period_from, 'FMDD Mon') || ' – ' || to_char(sp.period_to, 'FMDD Mon')
                when sp.kind = 'salary' then 'Salary' else 'Advance' end;
  tx := lower(coalesce(sp.tx_hash, ''));
  insert into public.activity (wallet_address, user_id, tx_hash, activity_type, amount, usd_value, token_symbol,
                               counterparty_address, status, explorer_url, metadata, created_at)
  values (lower(staff.wallet_address), staff.id,
          case when tx <> '' then 'bulkrecv_' || tx else 'salary_' || sp.id::text end,
          'bulk', sp.amount, sp.amount, 'USDC', lower(owner.wallet_address), 'completed',
          case when tx <> '' then 'https://explorer.testnet.arc.io/tx/' || tx end,
          jsonb_build_object('direction', 'received', 'kind', 'payroll', 'salaryKind', sp.kind,
            'fromName', biz, 'fromUsername', case when owner.username is not null then owner.username || '.arc' end,
            'purpose', label, 'periodFrom', sp.period_from, 'periodTo', sp.period_to,
            'summary', sp.summary, 'advanceDeducted', sp.advance_deducted, 'salaryPaymentId', sp.id),
          sp.created_at)
  on conflict (tx_hash, wallet_address) do update
    set metadata = public.activity.metadata || excluded.metadata, user_id = coalesce(public.activity.user_id, excluded.user_id);
end $function$;
revoke all on function public.salary_activity_row(uuid) from public, anon, authenticated;

create or replace function public.record_salary_payment(p_staff uuid, p_kind text, p_amount numeric, p_from date, p_to date, p_earned numeric, p_overtime numeric, p_advance_deducted numeric, p_summary jsonb, p_tx text)
returns uuid language plpgsql security definer set search_path to '' as $function$
declare s public.business_staff; v_id uuid; biz text;
begin
  select * into s from public.business_staff where owner_auth_uid = auth.uid() and staff_auth_uid = p_staff;
  if s.id is null then raise exception 'Not your staff'; end if;
  if p_kind not in ('salary', 'advance') or coalesce(p_amount, 0) <= 0 then raise exception 'Nothing to record'; end if;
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

-- Earlier salaries and advances.
do $$ declare r record; begin
  for r in select id from public.business_salary_payments loop perform public.salary_activity_row(r.id); end loop;
end $$;
