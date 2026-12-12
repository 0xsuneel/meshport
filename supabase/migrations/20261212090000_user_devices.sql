-- Rewards device check (12 Dec 2026).
--
-- Scratch-card USDC is limited per person ($1 a day, $3 a week), but a
-- "person" is an account, and accounts are free: one phone could make several
-- and pay between them to farm prizes. The app now sends a FingerprintJS
-- visitor ID once a day while signed in (src/lib/visitorId.ts). This keeps a
-- scrambled copy of it per account and adds one more limit: all accounts seen
-- on the same device in the last 30 days share $5 of USDC prizes a week.
-- Past it a card gives points instead, exactly like the other USDC limits.
--
-- It is a soft signal only: the ID is made in the browser (it can be faked or
-- left out, and two people can share one), so it never blocks a sign-in, a
-- payment or a card - it only trims the USDC part of a prize. One account on
-- its own device is unaffected ($5 is above its own $3 a week).

create table if not exists public.user_devices (
  user_id     uuid not null references public.users(id) on delete cascade,
  -- sha256 of the visitor ID: the raw ID is never stored.
  device_hash text not null check (device_hash ~ '^[0-9a-f]{64}$'),
  first_seen  timestamptz not null default now(),
  last_seen   timestamptz not null default now(),
  primary key (user_id, device_hash)
);
create index if not exists user_devices_hash on public.user_devices (device_hash, last_seen);
alter table public.user_devices enable row level security;
-- No policies: only the functions below read or write it.
revoke all on table public.user_devices from public, anon, authenticated;

-- The app's daily note: "this signed-in account is used on this device".
create or replace function public.note_device(p_visitor text)
returns boolean
language plpgsql security definer set search_path to '' as $$
declare
  me uuid := auth.uid();
  uid uuid;
  h text;
begin
  if me is null then return false; end if;
  if p_visitor is null or p_visitor !~ '^[0-9a-f]{32}$' then raise exception 'Bad device id'; end if;
  select id into uid from public.users where auth_uid = me limit 1;
  if uid is null then return false; end if;
  h := encode(sha256(convert_to('meshport-device:' || p_visitor, 'UTF8')), 'hex');
  -- At most 10 devices per account in 90 days, so made-up IDs can't pile up.
  if not exists (select 1 from public.user_devices where user_id = uid and device_hash = h)
     and (select count(*) from public.user_devices where user_id = uid) >= 10 then
    return false;
  end if;
  insert into public.user_devices (user_id, device_hash) values (uid, h)
    on conflict (user_id, device_hash) do update set last_seen = now();
  return true;
end;
$$;
revoke all on function public.note_device(text) from public, anon;
grant execute on function public.note_device(text) to authenticated, service_role;

-- The new limit, tunable like the others.
update public.reward_settings
   set value = value || '{"device_weekly_usdc_micro": 5000000}'::jsonb
 where key = 'limits' and not (value ? 'device_weekly_usdc_micro');

-- USDC this person may still get now: today's, this week's, this device's
-- week (all accounts seen on a device with this one) and everyone's budget,
-- whichever is least. Same signature; callers unchanged.
create or replace function public.reward_usdc_room(p_user text)
returns bigint
language plpgsql stable security definer set search_path to '' as $$
declare
  lim jsonb := coalesce((select value from public.reward_settings where key = 'limits'), '{}');
  day_start timestamptz := date_trunc('day', now() at time zone 'utc') at time zone 'utc';
  mine_today bigint; mine_week bigint; all_today bigint; device_week bigint;
begin
  select coalesce(sum(usdc_micro), 0) into mine_today from public.scratch_cards where user_id = p_user and created_at >= day_start;
  select coalesce(sum(usdc_micro), 0) into mine_week from public.scratch_cards where user_id = p_user and created_at >= now() - interval '7 days';
  select coalesce(sum(usdc_micro), 0) into all_today from public.scratch_cards where created_at >= day_start;
  select coalesce(sum(c.usdc_micro), 0) into device_week
    from public.scratch_cards c
   where c.created_at >= now() - interval '7 days'
     and c.user_id in (
       select distinct d2.user_id::text
         from public.user_devices d1
         join public.user_devices d2 on d2.device_hash = d1.device_hash
        where d1.user_id::text = p_user
          and d1.last_seen >= now() - interval '30 days'
          and d2.last_seen >= now() - interval '30 days');
  return greatest(0, least(
    coalesce((lim->>'daily_usdc_micro')::bigint, 1000000) - mine_today,
    coalesce((lim->>'weekly_usdc_micro')::bigint, 3000000) - mine_week,
    coalesce((lim->>'device_weekly_usdc_micro')::bigint, 5000000) - device_week,
    coalesce((lim->>'global_daily_usdc_micro')::bigint, 25000000) - all_today));
end;
$$;
revoke all on function public.reward_usdc_room(text) from public, anon, authenticated;

-- Kept 90 days after the device was last seen, then deleted.
select cron.schedule('user-devices-purge', '17 3 * * *',
  $$delete from public.user_devices where last_seen < now() - interval '90 days'$$);
