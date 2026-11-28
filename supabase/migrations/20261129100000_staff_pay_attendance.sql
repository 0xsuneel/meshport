-- Staff pay, attendance with approval, overtime and salaries (29 Nov).
--
-- Each staff member gets a pay (monthly / weekly / daily, an amount, a weekly
-- off, shift hours, overtime). Every working day has a status: the staff
-- member marks themselves present ("waiting") and the owner approves it, or
-- the owner marks the day (present, half day, absent, leave). Overtime comes
-- from check-in / check-out beyond the shift, or the staff member asks for it;
-- only what the owner approves is paid. Salaries are worked out in the app
-- (lib/staffPay.ts) from these days and paid from Pay staff; each payment is
-- recorded here, and a salary closes its period: counting starts again the
-- day after (paid_until). Every "day" is the business's day (business_tz).

-- ── Pay on the staff row ───────────────────────────────────────────────────
alter table public.business_staff
  add column if not exists pay_type text check (pay_type in ('monthly', 'weekly', 'daily')),
  add column if not exists pay_amount numeric check (pay_amount is null or pay_amount >= 0),
  -- 0 = Sunday … 6 = Saturday; paid days off (monthly / weekly pay).
  add column if not exists weekly_off int[] not null default '{}',
  add column if not exists shift_hours numeric not null default 8 check (shift_hours > 0 and shift_hours <= 24),
  add column if not exists ot_mode text not null default 'off' check (ot_mode in ('off', 'hourly', 'multiple')),
  -- hourly: $ per hour; multiple: × the normal hourly pay (1, 1.5, 2).
  add column if not exists ot_rate numeric check (ot_rate is null or ot_rate >= 0),
  -- Work on a weekly off: paid as overtime (the shift's hours) or as an extra normal day.
  add column if not exists off_day_work text not null default 'normal' check (off_day_work in ('normal', 'overtime')),
  add column if not exists pay_start date,
  -- The last day the latest salary covered; the next period starts the day after.
  add column if not exists paid_until date;

-- ── One row per staff member per day ───────────────────────────────────────
create table if not exists public.business_staff_days (
  id               uuid primary key default gen_random_uuid(),
  owner_auth_uid   uuid not null,
  staff_auth_uid   uuid not null,
  day              date not null,
  status           text not null check (status in ('waiting', 'present', 'half', 'absent', 'leave', 'rejected')),
  marked_by        text not null default 'staff' check (marked_by in ('staff', 'owner')),
  marked_at        timestamptz not null default now(),
  decided_at       timestamptz,
  -- Overtime: what's asked (from the shift, or by the staff member) and what the owner approved.
  ot_asked_minutes int not null default 0 check (ot_asked_minutes >= 0),
  ot_minutes       int not null default 0 check (ot_minutes >= 0 and ot_minutes <= 1440),
  ot_status        text not null default 'none' check (ot_status in ('none', 'waiting', 'approved', 'rejected')),
  ot_note          text check (ot_note is null or char_length(ot_note) <= 140),
  in_lat           double precision,
  in_lng           double precision,
  unique (owner_auth_uid, staff_auth_uid, day)
);
create index if not exists business_staff_days_owner_idx on public.business_staff_days(owner_auth_uid, day desc);
create index if not exists business_staff_days_staff_idx on public.business_staff_days(staff_auth_uid, day desc);
alter table public.business_staff_days enable row level security;
drop policy if exists staff_days_read on public.business_staff_days;
create policy staff_days_read on public.business_staff_days for select to authenticated
  using (owner_auth_uid = (select auth.uid()) or staff_auth_uid = (select auth.uid()));

-- ── Salary and advance payments ────────────────────────────────────────────
create table if not exists public.business_salary_payments (
  id               uuid primary key default gen_random_uuid(),
  owner_auth_uid   uuid not null,
  staff_auth_uid   uuid not null,
  kind             text not null check (kind in ('salary', 'advance')),
  period_from      date,
  period_to        date,
  amount           numeric not null check (amount > 0),
  earned           numeric,
  overtime         numeric,
  advance_deducted numeric not null default 0,
  -- Days present / half / absent / leave / off, overtime minutes (the slip).
  summary          jsonb not null default '{}',
  tx_hash          text,
  created_at       timestamptz not null default now()
);
create index if not exists business_salary_payments_idx on public.business_salary_payments(owner_auth_uid, staff_auth_uid, created_at desc);
alter table public.business_salary_payments enable row level security;
drop policy if exists salary_payments_read on public.business_salary_payments;
create policy salary_payments_read on public.business_salary_payments for select to authenticated
  using (owner_auth_uid = (select auth.uid()) or staff_auth_uid = (select auth.uid()));

-- Who to tell: the owner's / a staff member's user id (notifications).
create or replace function public.business_owner_user(p_owner uuid)
returns text language sql stable security definer set search_path to '' as $function$
  select u.id::text from public.users u where u.auth_uid = p_owner limit 1
$function$;
revoke execute on function public.business_owner_user(uuid) from anon, authenticated, public;

-- A day the owner can still change: in the open period (after the last salary), not in the future.
create or replace function public.staff_day_open(p_owner uuid, p_staff uuid, p_day date)
returns boolean language sql stable security definer set search_path to '' as $function$
  select p_day <= public.business_today(p_owner)
     and p_day > coalesce((select s.paid_until from public.business_staff s
                            where s.owner_auth_uid = p_owner and s.staff_auth_uid = p_staff), '1900-01-01'::date)
$function$;
revoke execute on function public.staff_day_open(uuid, uuid, date) from anon, authenticated, public;

-- ── Staff: mark present today (also checks in) ─────────────────────────────
create or replace function public.staff_mark_present(p_owner uuid, p_lat double precision default null, p_lng double precision default null)
returns text language plpgsql security definer set search_path to '' as $function$
declare s public.business_staff; today date; cur text; tz text;
begin
  select * into s from public.business_staff where owner_auth_uid = p_owner and staff_auth_uid = auth.uid() and status = 'active';
  if s.id is null then raise exception 'You are not staff here'; end if;
  today := public.business_today(p_owner); tz := public.business_tz(p_owner);
  select d.status into cur from public.business_staff_days d where d.owner_auth_uid = p_owner and d.staff_auth_uid = auth.uid() and d.day = today;
  if cur is null or cur = 'rejected' then
    insert into public.business_staff_days (owner_auth_uid, staff_auth_uid, day, status, marked_by, in_lat, in_lng)
    values (p_owner, auth.uid(), today, 'waiting', 'staff', p_lat, p_lng)
    on conflict (owner_auth_uid, staff_auth_uid, day) do update set status = 'waiting', marked_by = 'staff', marked_at = now(),
      decided_at = null, in_lat = excluded.in_lat, in_lng = excluded.in_lng;
    insert into public.notifications (user_id, type, title, message, read)
    select public.business_owner_user(p_owner), 'business_staff_present', s.staff_username || '.arc marked present',
           to_char(now() at time zone tz, 'FMHH12:MI AM') || ' · Approve it in Business → Attendance.', false
     where public.business_owner_user(p_owner) is not null;
    cur := 'waiting';
  end if;
  -- The shift starts too (hours and overtime come from check-in / check-out).
  perform public.staff_check_in(p_owner, p_lat, p_lng);
  return cur;
end $function$;
revoke execute on function public.staff_mark_present(uuid, double precision, double precision) from anon, public;
grant execute on function public.staff_mark_present(uuid, double precision, double precision) to authenticated;

-- ── Staff: ask for overtime on a day (last 7 days) ─────────────────────────
create or replace function public.staff_ask_overtime(p_owner uuid, p_day date, p_minutes int, p_note text default null)
returns void language plpgsql security definer set search_path to '' as $function$
declare s public.business_staff; today date;
begin
  select * into s from public.business_staff where owner_auth_uid = p_owner and staff_auth_uid = auth.uid() and status = 'active';
  if s.id is null then raise exception 'You are not staff here'; end if;
  if s.ot_mode = 'off' then raise exception 'Overtime isn''t paid here - ask the owner'; end if;
  today := public.business_today(p_owner);
  if p_day > today or p_day < today - 7 then raise exception 'Ask for overtime within 7 days'; end if;
  if not public.staff_day_open(p_owner, auth.uid(), p_day) then raise exception 'That day is already paid'; end if;
  if p_minutes is null or p_minutes < 15 or p_minutes > 960 then raise exception 'Overtime is 15 minutes to 16 hours'; end if;
  insert into public.business_staff_days (owner_auth_uid, staff_auth_uid, day, status, marked_by, ot_asked_minutes, ot_status, ot_note)
  values (p_owner, auth.uid(), p_day, 'waiting', 'staff', p_minutes, 'waiting', nullif(trim(coalesce(p_note, '')), ''))
  on conflict (owner_auth_uid, staff_auth_uid, day) do update
    set ot_asked_minutes = excluded.ot_asked_minutes, ot_status = 'waiting', ot_note = excluded.ot_note;
  insert into public.notifications (user_id, type, title, message, read)
  select public.business_owner_user(p_owner), 'business_staff_overtime',
         s.staff_username || '.arc asks for ' || public.staff_hm(p_minutes) || ' overtime',
         to_char(p_day, 'FMDD Mon') || coalesce(' · ' || nullif(trim(coalesce(p_note, '')), ''), '') || ' · Approve it in Business → Attendance.', false
   where public.business_owner_user(p_owner) is not null;
end $function$;

create or replace function public.staff_hm(p_minutes int)
returns text language sql immutable set search_path to '' as $function$
  select case when p_minutes % 60 = 0 then (p_minutes / 60) || 'h' when p_minutes < 60 then p_minutes || 'm'
              else (p_minutes / 60) || 'h ' || (p_minutes % 60) || 'm' end
$function$;
revoke execute on function public.staff_ask_overtime(uuid, date, int, text) from anon, public;
grant execute on function public.staff_ask_overtime(uuid, date, int, text) to authenticated;

-- ── Owner: mark a day (present / half / absent / leave / rejected) ─────────
create or replace function public.owner_set_staff_day(p_staff uuid, p_day date, p_status text)
returns void language plpgsql security definer set search_path to '' as $function$
declare s public.business_staff; prev text;
begin
  select * into s from public.business_staff where owner_auth_uid = auth.uid() and staff_auth_uid = p_staff;
  if s.id is null then raise exception 'Not your staff'; end if;
  if not public.staff_day_open(auth.uid(), p_staff, p_day) then raise exception 'That day is paid already, or still to come'; end if;
  select d.status into prev from public.business_staff_days d where d.owner_auth_uid = auth.uid() and d.staff_auth_uid = p_staff and d.day = p_day;
  if p_status not in ('present', 'half', 'absent', 'leave', 'rejected') then raise exception 'Unknown status'; end if;
  insert into public.business_staff_days (owner_auth_uid, staff_auth_uid, day, status, marked_by, decided_at)
  values (auth.uid(), p_staff, p_day, p_status, 'owner', now())
  on conflict (owner_auth_uid, staff_auth_uid, day) do update set status = excluded.status, decided_at = now(),
    marked_by = case when public.business_staff_days.status = 'waiting' then public.business_staff_days.marked_by else 'owner' end;
  -- Tell them when their own request was answered.
  if prev = 'waiting' and s.staff_user_id is not null then
    insert into public.notifications (user_id, type, title, message, read)
    values (s.staff_user_id::text, 'business_staff_day',
            case when p_status = 'rejected' then 'Attendance not approved' else 'Attendance approved' end,
            to_char(p_day, 'FMDD Mon') || ': ' || case p_status when 'present' then 'present' when 'half' then 'half day'
              when 'leave' then 'on leave' when 'absent' then 'absent' else 'not approved - talk to the owner' end || '.', false);
  end if;
end $function$;
revoke execute on function public.owner_set_staff_day(uuid, date, text) from anon, public;
grant execute on function public.owner_set_staff_day(uuid, date, text) to authenticated;

-- ── Owner: overtime on a day (minutes approved; 0 = rejected) ──────────────
create or replace function public.owner_set_overtime(p_staff uuid, p_day date, p_minutes int)
returns void language plpgsql security definer set search_path to '' as $function$
declare s public.business_staff; was text;
begin
  select * into s from public.business_staff where owner_auth_uid = auth.uid() and staff_auth_uid = p_staff;
  if s.id is null then raise exception 'Not your staff'; end if;
  if not public.staff_day_open(auth.uid(), p_staff, p_day) then raise exception 'That day is paid already, or still to come'; end if;
  if p_minutes is null or p_minutes < 0 or p_minutes > 960 then raise exception 'Overtime is up to 16 hours'; end if;
  select d.ot_status into was from public.business_staff_days d where d.owner_auth_uid = auth.uid() and d.staff_auth_uid = p_staff and d.day = p_day;
  insert into public.business_staff_days (owner_auth_uid, staff_auth_uid, day, status, marked_by, decided_at, ot_minutes, ot_status)
  values (auth.uid(), p_staff, p_day, 'present', 'owner', now(), p_minutes, case when p_minutes > 0 then 'approved' else 'rejected' end)
  on conflict (owner_auth_uid, staff_auth_uid, day) do update
    set ot_minutes = excluded.ot_minutes, ot_status = excluded.ot_status;
  if was = 'waiting' and s.staff_user_id is not null then
    insert into public.notifications (user_id, type, title, message, read)
    values (s.staff_user_id::text, 'business_staff_overtime',
            case when p_minutes > 0 then 'Overtime approved · ' || public.staff_hm(p_minutes) else 'Overtime not approved' end,
            to_char(p_day, 'FMDD Mon') || '.', false);
  end if;
end $function$;
revoke execute on function public.owner_set_overtime(uuid, date, int) from anon, public;
grant execute on function public.owner_set_overtime(uuid, date, int) to authenticated;

-- ── Overtime from the shift: on check-out, hours beyond the shift are asked ─
create or replace function public.staff_shift_overtime()
returns trigger language plpgsql security definer set search_path to '' as $function$
declare s public.business_staff; tz text; d date; worked int; extra int;
begin
  if new.check_out is null or old.check_out is not null then return new; end if;
  select * into s from public.business_staff where owner_auth_uid = new.owner_auth_uid and staff_auth_uid = new.staff_auth_uid;
  if s.id is null or s.ot_mode = 'off' then return new; end if;
  tz := public.business_tz(new.owner_auth_uid);
  d := (new.check_in at time zone tz)::date;
  select coalesce(sum(extract(epoch from (coalesce(a.check_out, now()) - a.check_in)) / 60), 0)::int into worked
    from public.business_attendance a
   where a.owner_auth_uid = new.owner_auth_uid and a.staff_auth_uid = new.staff_auth_uid
     and (a.check_in at time zone tz)::date = d;
  -- Rounded down to 15 minutes; under 15 minutes isn't overtime.
  extra := ((worked - (s.shift_hours * 60)::int) / 15) * 15;
  if extra < 15 then return new; end if;
  update public.business_staff_days set ot_asked_minutes = extra, ot_status = 'waiting'
   where owner_auth_uid = new.owner_auth_uid and staff_auth_uid = new.staff_auth_uid and day = d
     and ot_status in ('none', 'waiting') and extra > ot_asked_minutes;
  if found then
    insert into public.notifications (user_id, type, title, message, read)
    select public.business_owner_user(new.owner_auth_uid), 'business_staff_overtime',
           s.staff_username || '.arc · ' || public.staff_hm(extra) || ' overtime',
           to_char(d, 'FMDD Mon') || ': worked ' || public.staff_hm(worked) || ' · Approve it in Business → Attendance.', false
     where public.business_owner_user(new.owner_auth_uid) is not null;
  end if;
  return new;
exception when others then return new;
end $function$;
drop trigger if exists staff_shift_overtime on public.business_attendance;
create trigger staff_shift_overtime after update of check_out on public.business_attendance
  for each row execute function public.staff_shift_overtime();

-- ── Owner: record a salary / advance just paid (Pay staff) ─────────────────
create or replace function public.record_salary_payment(p_staff uuid, p_kind text, p_amount numeric, p_from date, p_to date,
  p_earned numeric, p_overtime numeric, p_advance_deducted numeric, p_summary jsonb, p_tx text)
returns uuid language plpgsql security definer set search_path to '' as $function$
declare s public.business_staff; v_id uuid;
begin
  select * into s from public.business_staff where owner_auth_uid = auth.uid() and staff_auth_uid = p_staff;
  if s.id is null then raise exception 'Not your staff'; end if;
  if p_kind not in ('salary', 'advance') or coalesce(p_amount, 0) <= 0 then raise exception 'Nothing to record'; end if;
  insert into public.business_salary_payments (owner_auth_uid, staff_auth_uid, kind, period_from, period_to, amount, earned, overtime,
    advance_deducted, summary, tx_hash)
  values (auth.uid(), p_staff, p_kind, p_from, p_to, round(p_amount, 6), p_earned, p_overtime, greatest(coalesce(p_advance_deducted, 0), 0),
    coalesce(p_summary, '{}'), p_tx)
  returning id into v_id;
  -- A salary closes its period: counting starts again the day after.
  if p_kind = 'salary' and p_to is not null then
    update public.business_staff set paid_until = greatest(coalesce(paid_until, p_to), p_to) where id = s.id;
  end if;
  if s.staff_user_id is not null then
    insert into public.notifications (user_id, type, title, message, read)
    values (s.staff_user_id::text, 'business_salary_paid',
            case when p_kind = 'salary' then 'Salary paid · $' else 'Advance paid · $' end || trim(to_char(p_amount, 'FM999,999,990.00')),
            case when p_kind = 'salary' and p_from is not null then to_char(p_from, 'FMDD Mon') || ' – ' || to_char(p_to, 'FMDD Mon') || ' · ' else '' end
              || 'See the slip in My pay.', false);
  end if;
  return v_id;
end $function$;
revoke execute on function public.record_salary_payment(uuid, text, numeric, date, date, numeric, numeric, numeric, jsonb, text) from anon, public;
grant execute on function public.record_salary_payment(uuid, text, numeric, date, date, numeric, numeric, numeric, jsonb, text) to authenticated;

-- ── Payday reminder (hourly; once a day per business, in its time zone) ────
-- Monthly: the month's last day. Weekly: 7 days since the period started.
-- Daily: in the evening (from 6 PM) of a day someone worked.
create table if not exists public.business_salary_reminded (
  owner_auth_uid uuid primary key,
  day            date not null
);
alter table public.business_salary_reminded enable row level security;

create or replace function public.business_salary_reminders()
returns void language plpgsql security definer set search_path to '' as $function$
declare b record; tz text; today date; n int; hr int;
begin
  for b in select distinct s.owner_auth_uid from public.business_staff s
            where s.status = 'active' and s.pay_type is not null and coalesce(s.pay_amount, 0) > 0
  loop
    begin
      tz := public.business_tz(b.owner_auth_uid);
      today := (now() at time zone tz)::date;
      hr := extract(hour from (now() at time zone tz))::int;
      if hr < 9 then continue; end if;
      if exists (select 1 from public.business_salary_reminded r where r.owner_auth_uid = b.owner_auth_uid and r.day = today) then continue; end if;
      select count(*) into n from public.business_staff s
       where s.owner_auth_uid = b.owner_auth_uid and s.status = 'active' and s.pay_type is not null and coalesce(s.pay_amount, 0) > 0
         and (
           (s.pay_type = 'monthly' and today = (date_trunc('month', today) + interval '1 month - 1 day')::date)
           or (s.pay_type = 'weekly' and today - coalesce(s.paid_until + 1, s.pay_start, s.created_at::date) >= 6)
           or (s.pay_type = 'daily' and hr >= 18 and exists (select 1 from public.business_staff_days d
                 where d.owner_auth_uid = s.owner_auth_uid and d.staff_auth_uid = s.staff_auth_uid
                   and d.day > coalesce(s.paid_until, '1900-01-01'::date) and d.status in ('present', 'half')))
         );
      if n > 0 then
        insert into public.notifications (user_id, type, title, message, read)
        select public.business_owner_user(b.owner_auth_uid), 'business_salary_due',
               'Salaries due · ' || n || case when n = 1 then ' staff member' else ' staff' end,
               'Their pay is worked out from attendance - open Business → Pay staff.', false
         where public.business_owner_user(b.owner_auth_uid) is not null;
        insert into public.business_salary_reminded (owner_auth_uid, day) values (b.owner_auth_uid, today)
        on conflict (owner_auth_uid) do update set day = excluded.day;
      end if;
    exception when others then null;
    end;
  end loop;
end $function$;
revoke execute on function public.business_salary_reminders() from anon, authenticated, public;

select cron.schedule('business-salary-reminders', '13 * * * *', $cron$select public.business_salary_reminders()$cron$);

-- ── Half day: staff leaving early ask for it (the owner approves) ──────────
alter table public.business_staff_days add column if not exists asked_half boolean not null default false;

create or replace function public.staff_ask_half_day(p_owner uuid)
returns void language plpgsql security definer set search_path to '' as $function$
declare s public.business_staff; today date;
begin
  select * into s from public.business_staff where owner_auth_uid = p_owner and staff_auth_uid = auth.uid() and status = 'active';
  if s.id is null then raise exception 'You are not staff here'; end if;
  today := public.business_today(p_owner);
  if not public.staff_day_open(p_owner, auth.uid(), today) then raise exception 'Today is already paid'; end if;
  insert into public.business_staff_days (owner_auth_uid, staff_auth_uid, day, status, marked_by, asked_half)
  values (p_owner, auth.uid(), today, 'waiting', 'staff', true)
  on conflict (owner_auth_uid, staff_auth_uid, day) do update set status = 'waiting', asked_half = true, decided_at = null;
  perform public.staff_check_out(p_owner);
  insert into public.notifications (user_id, type, title, message, read)
  select public.business_owner_user(p_owner), 'business_staff_present', s.staff_username || '.arc asks for a half day',
         'Left early today · Approve it in Business → Attendance.', false
   where public.business_owner_user(p_owner) is not null;
end $function$;
revoke execute on function public.staff_ask_half_day(uuid) from anon, public;
grant execute on function public.staff_ask_half_day(uuid) to authenticated;

-- The business's today and time zone, for the owner and its staff.
create or replace function public.business_day_info(p_owner uuid)
returns jsonb language plpgsql stable security definer set search_path to '' as $function$
begin
  if auth.uid() is distinct from p_owner and not exists (select 1 from public.business_staff s
      where s.owner_auth_uid = p_owner and s.staff_auth_uid = auth.uid() and s.status = 'active') then
    raise exception 'Not your business';
  end if;
  return jsonb_build_object('today', public.business_today(p_owner), 'tz', public.business_tz(p_owner));
end $function$;
revoke execute on function public.business_day_info(uuid) from anon, public;
grant execute on function public.business_day_info(uuid) to authenticated;
