-- A forgotten check-out (5 Dec audit): one shift checked in on 29 Nov was
-- still open six days later. Every later Mark present / Check in did nothing
-- (staff_check_in returns while any shift is open), and the next Check out
-- would have closed the 29 Nov shift at now() - about 140 hours - and asked
-- the owner for ~130 h of overtime.
--
-- Like other shift apps (auto clock-out at the end of the shift, flagged for
-- the manager), a shift still open from an earlier business day is closed
-- at the end of its shift (check-in + shift hours, never past that day's
-- midnight), marked auto_closed, and never turned into overtime.

alter table public.business_attendance add column if not exists auto_closed boolean not null default false;

-- Close this person's shifts still open from before today (their business's day).
create or replace function public.staff_close_stale_shifts(p_owner uuid, p_staff uuid)
returns void language plpgsql security definer set search_path to '' as $function$
declare tz text := public.business_tz(p_owner); today date := public.business_today(p_owner); hrs numeric;
begin
  select coalesce(s.shift_hours, 8) into hrs from public.business_staff s where s.owner_auth_uid = p_owner and s.staff_auth_uid = p_staff;
  update public.business_attendance a
     set check_out = least(a.check_in + make_interval(mins => (coalesce(hrs, 8) * 60)::int),
                           ((((a.check_in at time zone tz)::date + 1)::timestamp) at time zone tz)),
         auto_closed = true
   where a.owner_auth_uid = p_owner and a.staff_auth_uid = p_staff and a.check_out is null
     and (a.check_in at time zone tz)::date < today;
end $function$;
revoke execute on function public.staff_close_stale_shifts(uuid, uuid) from anon, public, authenticated;

create or replace function public.staff_check_in(p_owner uuid, p_lat double precision default null, p_lng double precision default null)
returns void language plpgsql security definer set search_path to '' as $function$
declare ct uuid;
begin
  if not exists (select 1 from public.business_staff s where s.owner_auth_uid = p_owner and s.staff_auth_uid = auth.uid() and s.status = 'active') then
    raise exception 'You are not staff here';
  end if;
  perform public.staff_close_stale_shifts(p_owner, auth.uid());
  if exists (select 1 from public.business_attendance a where a.owner_auth_uid = p_owner and a.staff_auth_uid = auth.uid() and a.check_out is null) then
    return;
  end if;
  select c.id into ct from public.business_counters c where c.owner_auth_uid = p_owner and auth.uid() = any(c.staff_uids) order by c.created_at limit 1;
  insert into public.business_attendance (owner_auth_uid, staff_auth_uid, counter_id, in_lat, in_lng)
  values (p_owner, auth.uid(), ct, p_lat, p_lng);
end $function$;

-- Check out ends today's shift; one left open from an earlier day is closed
-- at its shift's end instead of now().
create or replace function public.staff_check_out(p_owner uuid)
returns void language plpgsql security definer set search_path to '' as $function$
begin
  perform public.staff_close_stale_shifts(p_owner, auth.uid());
  update public.business_attendance set check_out = now()
   where owner_auth_uid = p_owner and staff_auth_uid = auth.uid() and check_out is null;
end $function$;

create or replace function public.staff_shift_overtime()
returns trigger language plpgsql security definer set search_path to '' as $function$
declare s public.business_staff; tz text; d date; worked int; extra int;
begin
  if new.check_out is null or old.check_out is not null or new.auto_closed then return new; end if;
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

-- The shifts already left open (one, from 29 Nov).
do $$
declare r record;
begin
  for r in select distinct owner_auth_uid, staff_auth_uid from public.business_attendance where check_out is null loop
    perform public.staff_close_stale_shifts(r.owner_auth_uid, r.staff_auth_uid);
  end loop;
end $$;
