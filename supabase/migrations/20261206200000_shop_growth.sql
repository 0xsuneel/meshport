-- Business, 6 Dec 2026 (one change for several features):
--  · Monthly summary push on the 1st (biz_summary_monthly), and a daily sales goal.
--  · Shop location: a pin per store, shown to customers exactly, as an area, or not at all.
--    Staff marking present / checking in far from the pin is recorded (in_distance_m).
--  · Reviews: customers who paid rate a business once (1-5 stars, a comment); the owner replies or reports.
--  · Offers & notices: short messages a business shows customers between two dates.
--  · shop_extras: what a customer sees about a shop (rating, offers, location) in one call.

-- ── Summaries and goal ──────────────────────────────────────────────────
alter table public.users
  add column if not exists biz_summary_monthly boolean not null default true,
  add column if not exists business_monthly_on date,
  add column if not exists biz_daily_goal numeric;
do $$ begin
  alter table public.users add constraint users_biz_daily_goal_chk check (biz_daily_goal is null or (biz_daily_goal > 0 and biz_daily_goal <= 10000000));
exception when duplicate_object then null; end $$;

create or replace function public.get_my_business_alerts()
returns jsonb language sql stable security definer set search_path to '' as $$
  select jsonb_build_object(
    'daily', u.biz_summary_daily, 'hour', u.biz_summary_hour, 'weekly', u.biz_summary_weekly,
    'monthly', u.biz_summary_monthly, 'dailyGoal', u.biz_daily_goal,
    'cashoutDay', u.biz_cashout_dow, 'cashoutHour', u.biz_cashout_hour,
    'timeZone', coalesce(u.time_zone, 'UTC'))
    from public.users u where u.auth_uid = auth.uid() limit 1
$$;

create or replace function public.set_my_business_monthly(p_on boolean)
returns void language plpgsql security definer set search_path to '' as $function$
begin
  update public.users set biz_summary_monthly = coalesce(p_on, true) where auth_uid = auth.uid() and account_type = 'business';
  if not found then raise exception 'Business accounts only'; end if;
end $function$;

create or replace function public.set_my_daily_goal(p_goal numeric)
returns void language plpgsql security definer set search_path to '' as $function$
begin
  if p_goal is not null and (p_goal <= 0 or p_goal > 10000000) then raise exception 'Enter a goal above $0'; end if;
  update public.users set biz_daily_goal = round(p_goal, 2) where auth_uid = auth.uid() and account_type = 'business';
  if not found then raise exception 'Business accounts only'; end if;
end $function$;

revoke execute on function public.set_my_business_monthly(boolean) from anon, public;
revoke execute on function public.set_my_daily_goal(numeric) from anon, public;
grant execute on function public.set_my_business_monthly(boolean) to authenticated;
grant execute on function public.set_my_daily_goal(numeric) to authenticated;

-- The hourly summaries, now with a monthly one on the 1st (last month, and the change on the month before).
create or replace function public.business_daily_summaries()
returns void language plpgsql security definer set search_path to '' as $function$
declare
  b record; tz text; local_now timestamp; today date; hr int; dow int;
  n int; total numeric; wk_start date; prev_total numeric; change text; m_start date; pm_start date;
begin
  for b in
    select u.id, u.auth_uid, u.wallet_address, coalesce(u.time_zone, 'UTC') as tz,
           u.business_summary_on, u.business_weekly_on, u.business_cashout_on, u.business_monthly_on,
           u.biz_summary_daily, u.biz_summary_hour, u.biz_summary_weekly, u.biz_summary_monthly, u.biz_cashout_dow, u.biz_cashout_hour
      from public.users u
     where u.account_type = 'business'
       and exists (select 1 from public.merchant_applications m where m.auth_uid = u.auth_uid and m.status = 'approved')
  loop
    begin
      tz := b.tz;
      local_now := now() at time zone tz;
      today := local_now::date;
      hr := extract(hour from local_now)::int;
      dow := extract(dow from local_now)::int;

      if b.biz_summary_daily and hr = b.biz_summary_hour and b.business_summary_on is distinct from today then
        select count(*), coalesce(sum(p.amount), 0) into n, total
          from public.merchant_payments p
         where p.merchant_wallet = lower(b.wallet_address)
           and coalesce(p.screen_flag, '') = ''
           and p.created_at >= (today::timestamp at time zone tz)
           and p.created_at < ((today + 1)::timestamp at time zone tz);
        update public.users set business_summary_on = today where id = b.id;
        if n > 0 then
          insert into public.notifications (user_id, type, title, message, read)
          values (b.id::text, 'business_daily_summary', 'Today: $' || trim(to_char(total, 'FM999,999,990.00')),
                  n || case when n = 1 then ' payment' else ' payments' end || ' received today. Tap to see them.', false);
        end if;
      end if;

      if b.biz_summary_weekly and dow = 1 and hr = b.biz_summary_hour and b.business_weekly_on is distinct from today then
        wk_start := today - 7;
        select count(*), coalesce(sum(p.amount), 0) into n, total
          from public.merchant_payments p
         where p.merchant_wallet = lower(b.wallet_address)
           and coalesce(p.screen_flag, '') = ''
           and p.created_at >= (wk_start::timestamp at time zone tz)
           and p.created_at < (today::timestamp at time zone tz);
        select coalesce(sum(p.amount), 0) into prev_total
          from public.merchant_payments p
         where p.merchant_wallet = lower(b.wallet_address)
           and coalesce(p.screen_flag, '') = ''
           and p.created_at >= ((wk_start - 7)::timestamp at time zone tz)
           and p.created_at < (wk_start::timestamp at time zone tz);
        update public.users set business_weekly_on = today where id = b.id;
        if n > 0 then
          change := case
            when prev_total <= 0 then ''
            when total >= prev_total then ', up ' || round((total - prev_total) / prev_total * 100) || '% on the week before'
            else ', down ' || round((prev_total - total) / prev_total * 100) || '% on the week before' end;
          insert into public.notifications (user_id, type, title, message, read)
          values (b.id::text, 'business_weekly_summary', 'Last week: $' || trim(to_char(total, 'FM999,999,990.00')),
                  n || case when n = 1 then ' payment' else ' payments' end || ' from ' || to_char(wk_start, 'FMDD Mon')
                  || ' to ' || to_char(today - 1, 'FMDD Mon') || change || '.', false);
        end if;
      end if;

      -- Monthly: the 1st, at the same hour - last calendar month.
      if b.biz_summary_monthly and extract(day from local_now)::int = 1 and hr = b.biz_summary_hour
         and b.business_monthly_on is distinct from today then
        m_start := (today - 1) - (extract(day from today - 1)::int - 1);   -- first day of last month
        pm_start := (m_start - 1) - (extract(day from m_start - 1)::int - 1);
        select count(*), coalesce(sum(p.amount), 0) into n, total
          from public.merchant_payments p
         where p.merchant_wallet = lower(b.wallet_address)
           and coalesce(p.screen_flag, '') = ''
           and p.created_at >= (m_start::timestamp at time zone tz)
           and p.created_at < (today::timestamp at time zone tz);
        select coalesce(sum(p.amount), 0) into prev_total
          from public.merchant_payments p
         where p.merchant_wallet = lower(b.wallet_address)
           and coalesce(p.screen_flag, '') = ''
           and p.created_at >= (pm_start::timestamp at time zone tz)
           and p.created_at < (m_start::timestamp at time zone tz);
        update public.users set business_monthly_on = today where id = b.id;
        if n > 0 then
          change := case
            when prev_total <= 0 then ''
            when total >= prev_total then ', up ' || round((total - prev_total) / prev_total * 100) || '% on ' || trim(to_char(pm_start, 'FMMonth'))
            else ', down ' || round((prev_total - total) / prev_total * 100) || '% on ' || trim(to_char(pm_start, 'FMMonth')) end;
          insert into public.notifications (user_id, type, title, message, read)
          values (b.id::text, 'business_monthly_summary', trim(to_char(m_start, 'FMMonth')) || ': $' || trim(to_char(total, 'FM999,999,990.00')),
                  n || case when n = 1 then ' payment' else ' payments' end || change || '. Tap to see your reports.', false);
        end if;
      end if;

      if b.biz_cashout_dow is not null and dow = b.biz_cashout_dow and hr = b.biz_cashout_hour
         and b.business_cashout_on is distinct from today then
        update public.users set business_cashout_on = today where id = b.id;
        insert into public.notifications (user_id, type, title, message, read)
        values (b.id::text, 'business_cashout_due', 'Cash-out day',
                'Time to cash out to your bank. Tap to open Cash out - you approve it once.', false);
      end if;
    exception when others then null; -- one bad row never stops the rest
    end;
  end loop;
end $function$;
revoke execute on function public.business_daily_summaries() from anon, authenticated, public;

-- ── Shop location ───────────────────────────────────────────────────────
alter table public.business_stores
  add column if not exists lat double precision,
  add column if not exists lng double precision,
  add column if not exists location_visibility text not null default 'exact';
do $$ begin
  alter table public.business_stores add constraint business_stores_location_chk check (
    (lat is null and lng is null) or (lat between -90 and 90 and lng between -180 and 180));
exception when duplicate_object then null; end $$;
do $$ begin
  alter table public.business_stores add constraint business_stores_location_visibility_chk check (location_visibility in ('exact', 'area', 'hidden'));
exception when duplicate_object then null; end $$;

-- Metres between two points (haversine).
create or replace function public.geo_distance_m(lat1 double precision, lng1 double precision, lat2 double precision, lng2 double precision)
returns integer language sql immutable set search_path to '' as $$
  select case when lat1 is null or lng1 is null or lat2 is null or lng2 is null then null else
    round(2 * 6371000 * asin(sqrt(
      power(sin(radians(lat2 - lat1) / 2), 2) + cos(radians(lat1)) * cos(radians(lat2)) * power(sin(radians(lng2 - lng1) / 2), 2))))::int end
$$;

-- How far a staff member is from their store's pin (their own store, else the main one). Null: no pin or no location.
create or replace function public.staff_distance_m(p_owner uuid, p_store uuid, p_lat double precision, p_lng double precision)
returns integer language sql stable security definer set search_path to '' as $$
  select public.geo_distance_m(s.lat, s.lng, p_lat, p_lng)
    from public.business_stores s
   where s.owner_auth_uid = p_owner and s.lat is not null
   order by (s.id = p_store) desc nulls last, s.is_default desc, s.created_at limit 1
$$;
revoke execute on function public.staff_distance_m(uuid, uuid, double precision, double precision) from anon, authenticated, public;

alter table public.business_staff_days add column if not exists in_distance_m integer;
alter table public.business_attendance add column if not exists in_distance_m integer;

create or replace function public.staff_mark_present(p_owner uuid, p_lat double precision default null, p_lng double precision default null)
returns text language plpgsql security definer set search_path to '' as $function$
declare s public.business_staff; today date; cur text; tz text; dist int;
begin
  select * into s from public.business_staff where owner_auth_uid = p_owner and staff_auth_uid = auth.uid() and status = 'active';
  if s.id is null then raise exception 'You are not staff here'; end if;
  today := public.business_today(p_owner); tz := public.business_tz(p_owner);
  dist := public.staff_distance_m(p_owner, s.store_id, p_lat, p_lng);
  select d.status into cur from public.business_staff_days d where d.owner_auth_uid = p_owner and d.staff_auth_uid = auth.uid() and d.day = today;
  if cur is null or cur = 'rejected' then
    insert into public.business_staff_days (owner_auth_uid, staff_auth_uid, day, status, marked_by, in_lat, in_lng, in_distance_m)
    values (p_owner, auth.uid(), today, 'waiting', 'staff', p_lat, p_lng, dist)
    on conflict (owner_auth_uid, staff_auth_uid, day) do update set status = 'waiting', marked_by = 'staff', marked_at = now(),
      decided_at = null, in_lat = excluded.in_lat, in_lng = excluded.in_lng, in_distance_m = excluded.in_distance_m;
    insert into public.notifications (user_id, type, title, message, read)
    select public.business_owner_user(p_owner), 'business_staff_present', s.staff_username || '.arc marked present',
           to_char(now() at time zone tz, 'FMHH12:MI AM')
             || case when dist > 200 then ' · Not at shop (' || case when dist >= 1000 then round(dist / 1000.0, 1) || ' km' else dist || ' m' end || ' away)' else '' end
             || ' · Approve it in Business → Attendance.', false
     where public.business_owner_user(p_owner) is not null;
    cur := 'waiting';
  end if;
  perform public.staff_check_in(p_owner, p_lat, p_lng);
  return cur;
end $function$;

create or replace function public.staff_check_in(p_owner uuid, p_lat double precision default null, p_lng double precision default null)
returns void language plpgsql security definer set search_path to '' as $function$
declare ct uuid; st uuid;
begin
  select s.store_id into st from public.business_staff s where s.owner_auth_uid = p_owner and s.staff_auth_uid = auth.uid() and s.status = 'active';
  if not found then raise exception 'You are not staff here'; end if;
  perform public.staff_close_stale_shifts(p_owner, auth.uid());
  if exists (select 1 from public.business_attendance a where a.owner_auth_uid = p_owner and a.staff_auth_uid = auth.uid() and a.check_out is null) then
    return;
  end if;
  select c.id into ct from public.business_counters c where c.owner_auth_uid = p_owner and auth.uid() = any(c.staff_uids) order by c.created_at limit 1;
  insert into public.business_attendance (owner_auth_uid, staff_auth_uid, counter_id, in_lat, in_lng, in_distance_m)
  values (p_owner, auth.uid(), ct, p_lat, p_lng, public.staff_distance_m(p_owner, st, p_lat, p_lng));
end $function$;

-- ── Reviews ─────────────────────────────────────────────────────────────
create table if not exists public.shop_reviews (
  id                 uuid primary key default gen_random_uuid(),
  owner_auth_uid     uuid not null,
  reviewer_auth_uid  uuid not null,
  reviewer_username  text not null,
  stars              smallint not null check (stars between 1 and 5),
  comment            text check (comment is null or char_length(comment) <= 280),
  reply              text check (reply is null or char_length(reply) <= 280),
  replied_at         timestamptz,
  reported_at        timestamptz,
  report_reason      text,
  hidden             boolean not null default false,   -- MeshPort hides abuse after a report
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  unique (owner_auth_uid, reviewer_auth_uid)
);
create index if not exists shop_reviews_owner_idx on public.shop_reviews (owner_auth_uid, created_at desc);
alter table public.shop_reviews enable row level security;   -- read and written through the functions below
revoke all on public.shop_reviews from anon, authenticated;

-- The business behind a username (approved businesses only).
create or replace function public.shop_owner_of(p_username text)
returns uuid language sql stable security definer set search_path to '' as $$
  select u.auth_uid from public.users u
   where lower(u.username) = lower(regexp_replace(trim(coalesce(p_username, '')), '(^@|\.arc$)', '', 'g'))
     and exists (select 1 from public.merchant_applications m where m.auth_uid = u.auth_uid and m.status = 'approved')
   limit 1
$$;
revoke execute on function public.shop_owner_of(text) from anon, authenticated, public;

-- Has the signed-in user paid this business (a confirmed payment, not held for review)?
create or replace function public.has_paid_shop(p_owner uuid)
returns boolean language sql stable security definer set search_path to '' as $$
  select exists (
    select 1 from public.merchant_payments p
      join public.users me on me.auth_uid = auth.uid()
      left join public.merchant_payment_intents i on i.id = p.intent_id
      left join public.users o on o.auth_uid = p_owner
     where p.customer_user_id = me.id::text and p.status = 'confirmed' and coalesce(p.screen_flag, '') = ''
       and (i.merchant_auth_uid = p_owner or p.merchant_wallet = lower(o.wallet_address)))
$$;
revoke execute on function public.has_paid_shop(uuid) from anon, authenticated, public;

create or replace function public.submit_shop_review(p_username text, p_stars int, p_comment text default null)
returns jsonb language plpgsql security definer set search_path to '' as $function$
declare o uuid; me record; c text := nullif(left(trim(coalesce(p_comment, '')), 280), ''); r public.shop_reviews; fresh boolean;
begin
  if auth.uid() is null then raise exception 'Sign in first'; end if;
  o := public.shop_owner_of(p_username);
  if o is null then raise exception 'Business not found'; end if;
  if o = auth.uid() then raise exception 'You can''t rate your own business'; end if;
  if p_stars is null or p_stars not between 1 and 5 then raise exception 'Pick 1 to 5 stars'; end if;
  if not public.has_paid_shop(o) then raise exception 'Only customers who paid here can rate it'; end if;
  select u.id, u.username into me from public.users u where u.auth_uid = auth.uid() limit 1;
  fresh := not exists (select 1 from public.shop_reviews x where x.owner_auth_uid = o and x.reviewer_auth_uid = auth.uid());
  insert into public.shop_reviews (owner_auth_uid, reviewer_auth_uid, reviewer_username, stars, comment)
  values (o, auth.uid(), coalesce(me.username, 'customer'), p_stars, c)
  on conflict (owner_auth_uid, reviewer_auth_uid) do update
    set stars = excluded.stars, comment = excluded.comment, reviewer_username = excluded.reviewer_username, updated_at = now()
  returning * into r;
  insert into public.notifications (user_id, type, title, message, read)
  select public.business_owner_user(o), 'business_review_new',
         case when fresh then 'New review: ' else 'Review updated: ' end || repeat('★', p_stars) || repeat('☆', 5 - p_stars),
         coalesce(me.username, 'A customer') || '.arc' || coalesce(': "' || left(c, 90) || case when char_length(c) > 90 then '…' else '' end || '"', ' rated you.'), false
   where public.business_owner_user(o) is not null;
  return jsonb_build_object('id', r.id, 'stars', r.stars, 'comment', r.comment);
end $function$;

create or replace function public.delete_my_shop_review(p_username text)
returns void language plpgsql security definer set search_path to '' as $function$
begin
  delete from public.shop_reviews where owner_auth_uid = public.shop_owner_of(p_username) and reviewer_auth_uid = auth.uid();
end $function$;

-- The signed-in customer's review of a shop, and whether they may write one.
create or replace function public.my_shop_review(p_username text)
returns jsonb language plpgsql stable security definer set search_path to '' as $function$
declare o uuid := public.shop_owner_of(p_username); r public.shop_reviews;
begin
  if o is null or auth.uid() is null then return jsonb_build_object('canReview', false); end if;
  select * into r from public.shop_reviews where owner_auth_uid = o and reviewer_auth_uid = auth.uid();
  return jsonb_build_object('canReview', o <> auth.uid() and public.has_paid_shop(o),
    'review', case when r.id is null then null else jsonb_build_object('stars', r.stars, 'comment', r.comment, 'reply', r.reply, 'at', r.updated_at) end);
end $function$;

-- Public: a shop's reviews, newest first (hidden ones left out).
create or replace function public.shop_reviews_public(p_username text, p_limit int default 20, p_offset int default 0)
returns table(id uuid, username text, stars smallint, comment text, reply text, replied_at timestamptz, at timestamptz)
language sql stable security definer set search_path to '' as $$
  select r.id, r.reviewer_username, r.stars, r.comment, r.reply, r.replied_at, r.updated_at
    from public.shop_reviews r
   where r.owner_auth_uid = public.shop_owner_of(p_username) and not r.hidden
   order by r.updated_at desc
   limit least(greatest(coalesce(p_limit, 20), 1), 50) offset greatest(coalesce(p_offset, 0), 0)
$$;

-- Owner: every review of their business (with reports).
create or replace function public.my_business_reviews()
returns table(id uuid, username text, stars smallint, comment text, reply text, replied_at timestamptz, reported boolean, hidden boolean, at timestamptz)
language sql stable security definer set search_path to '' as $$
  select r.id, r.reviewer_username, r.stars, r.comment, r.reply, r.replied_at, r.reported_at is not null, r.hidden, r.updated_at
    from public.shop_reviews r where r.owner_auth_uid = auth.uid()
   order by r.updated_at desc limit 500
$$;

create or replace function public.reply_shop_review(p_id uuid, p_reply text)
returns void language plpgsql security definer set search_path to '' as $function$
declare r public.shop_reviews; t text := nullif(left(trim(coalesce(p_reply, '')), 280), ''); shop text;
begin
  update public.shop_reviews set reply = t, replied_at = case when t is null then null else now() end
   where id = p_id and owner_auth_uid = auth.uid() returning * into r;
  if r.id is null then raise exception 'Review not found'; end if;
  if t is not null then
    select coalesce(nullif(u.store_name, ''), u.username) into shop from public.users u where u.auth_uid = auth.uid() limit 1;
    insert into public.notifications (user_id, type, title, message, read)
    select u.id::text, 'shop_review_reply', coalesce(shop, 'The business') || ' replied to your review', left(t, 140), false
      from public.users u where u.auth_uid = r.reviewer_auth_uid;
  end if;
end $function$;

create or replace function public.report_shop_review(p_id uuid, p_reason text default null)
returns void language plpgsql security definer set search_path to '' as $function$
begin
  update public.shop_reviews set reported_at = now(), report_reason = nullif(left(trim(coalesce(p_reason, '')), 200), '')
   where id = p_id and owner_auth_uid = auth.uid();
  if not found then raise exception 'Review not found'; end if;
end $function$;

-- ── Offers & notices ────────────────────────────────────────────────────
create table if not exists public.shop_offers (
  id              uuid primary key default gen_random_uuid(),
  owner_auth_uid  uuid not null default auth.uid(),
  store_id        uuid references public.business_stores(id) on delete cascade,
  kind            text not null default 'offer' check (kind in ('offer', 'notice', 'wish')),
  text            text not null check (char_length(trim(text)) between 2 and 140),
  starts_at       timestamptz not null default now(),
  ends_at         timestamptz,
  paused          boolean not null default false,
  created_at      timestamptz not null default now(),
  check (ends_at is null or ends_at > starts_at)
);
create index if not exists shop_offers_owner_idx on public.shop_offers (owner_auth_uid, created_at desc);
alter table public.shop_offers enable row level security;
drop policy if exists so_owner_select on public.shop_offers;
drop policy if exists so_owner_insert on public.shop_offers;
drop policy if exists so_owner_update on public.shop_offers;
drop policy if exists so_owner_delete on public.shop_offers;
create policy so_owner_select on public.shop_offers for select to authenticated using (owner_auth_uid = (select auth.uid()));
create policy so_owner_insert on public.shop_offers for insert to authenticated with check (
  owner_auth_uid = (select auth.uid())
  and exists (select 1 from public.merchant_applications m where m.auth_uid = (select auth.uid()) and m.status = 'approved')
  and (store_id is null or exists (select 1 from public.business_stores s where s.id = store_id and s.owner_auth_uid = (select auth.uid()))));
create policy so_owner_update on public.shop_offers for update to authenticated using (owner_auth_uid = (select auth.uid())) with check (
  owner_auth_uid = (select auth.uid())
  and (store_id is null or exists (select 1 from public.business_stores s where s.id = store_id and s.owner_auth_uid = (select auth.uid()))));
create policy so_owner_delete on public.shop_offers for delete to authenticated using (owner_auth_uid = (select auth.uid()));

-- ── What a customer sees about a shop ───────────────────────────────────
create or replace function public.shop_extras(p_username text, p_store uuid default null)
returns jsonb language plpgsql stable security definer set search_path to '' as $function$
declare o uuid := public.shop_owner_of(p_username); s record; avg_stars numeric; n int; offers jsonb; loc jsonb;
begin
  if o is null then return null; end if;
  select round(avg(r.stars)::numeric, 1), count(*) into avg_stars, n from public.shop_reviews r where r.owner_auth_uid = o and not r.hidden;
  select b.id, b.lat, b.lng, b.location_visibility, b.address into s
    from public.business_stores b
   where b.owner_auth_uid = o and ((p_store is not null and b.id = p_store) or b.is_default)
   order by (b.id = p_store) desc nulls last limit 1;
  select coalesce(jsonb_agg(jsonb_build_object('id', x.id, 'kind', x.kind, 'text', x.text, 'endsAt', x.ends_at) order by x.created_at desc), '[]'::jsonb)
    into offers
    from (select * from public.shop_offers f
           where f.owner_auth_uid = o and not f.paused and f.starts_at <= now() and (f.ends_at is null or f.ends_at > now())
             and (f.store_id is null or f.store_id = s.id)
           order by f.created_at desc limit 5) x;
  loc := case
    when s.lat is null or s.location_visibility = 'hidden' then null
    when s.location_visibility = 'area' then jsonb_build_object('lat', round(round(s.lat::numeric * 200) / 200, 3), 'lng', round(round(s.lng::numeric * 200) / 200, 3), 'approx', true)
    else jsonb_build_object('lat', round(s.lat::numeric, 6), 'lng', round(s.lng::numeric, 6), 'approx', false) end;
  return jsonb_build_object('rating', jsonb_build_object('avg', coalesce(avg_stars, 0), 'count', n), 'offers', offers, 'location', loc,
    'address', case when s.location_visibility = 'hidden' then null else nullif(trim(coalesce(s.address, '')), '') end);
end $function$;

revoke execute on function public.submit_shop_review(text, int, text) from anon, public;
revoke execute on function public.delete_my_shop_review(text) from anon, public;
revoke execute on function public.my_shop_review(text) from anon, public;
revoke execute on function public.my_business_reviews() from anon, public;
revoke execute on function public.reply_shop_review(uuid, text) from anon, public;
revoke execute on function public.report_shop_review(uuid, text) from anon, public;
grant execute on function public.submit_shop_review(text, int, text) to authenticated;
grant execute on function public.delete_my_shop_review(text) to authenticated;
grant execute on function public.my_shop_review(text) to authenticated;
grant execute on function public.my_business_reviews() to authenticated;
grant execute on function public.reply_shop_review(uuid, text) to authenticated;
grant execute on function public.report_shop_review(uuid, text) to authenticated;
-- Public, like shop_info: anyone with the shop's link.
grant execute on function public.shop_extras(text, uuid) to anon, authenticated;
grant execute on function public.shop_reviews_public(text, int, int) to anon, authenticated;
