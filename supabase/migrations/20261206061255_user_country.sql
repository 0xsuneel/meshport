-- Where each person lives (6 Dec 2026) - step 1 of country-aware features.
--   country     what the person chose (sign-up picker / one-time prompt /
--               Profile), ISO 3166-1 alpha-2. Used for wording and layout.
--   ip_country  where their last sign-in came from (Vercel's IP country,
--               written only by the server - api/geo). Later, features a
--               country switches off follow the stricter of the two.
-- Kept out of public.users on purpose: users rows are readable by everyone
-- (public profiles); this table only by its owner.

create table if not exists public.user_country (
  user_id        uuid primary key references public.users(id) on delete cascade,
  country        text check (country ~ '^[A-Z]{2}$'),
  country_set_at timestamptz,
  ip_country     text check (ip_country ~ '^[A-Z]{2}$'),
  ip_country_at  timestamptz
);
alter table public.user_country enable row level security;
drop policy if exists user_country_select on public.user_country;
create policy user_country_select on public.user_country for select to authenticated
  using (user_id = any ((select public.my_user_ids())::uuid[]));
-- No insert/update policies: writes go through the functions below.
revoke insert, update, delete on public.user_country from anon, authenticated;

-- The person sets their country (every account of their login).
create or replace function public.set_my_country(p_country text)
returns void
language plpgsql security definer set search_path to '' as $$
declare
  c text := upper(trim(coalesce(p_country, '')));
begin
  if auth.uid() is null then raise exception 'not signed in'; end if;
  if c !~ '^[A-Z]{2}$' then raise exception 'invalid country' using errcode = '22023'; end if;
  insert into public.user_country (user_id, country, country_set_at)
    select u, c, now() from unnest(public.my_user_ids()) u
  on conflict (user_id) do update set country = excluded.country, country_set_at = excluded.country_set_at;
end;
$$;
revoke all on function public.set_my_country(text) from public, anon;
grant execute on function public.set_my_country(text) to authenticated;

-- What the person chose, and where they last signed in from.
create or replace function public.my_country()
returns table (country text, ip_country text)
language sql stable security definer set search_path to '' as $$
  select c.country, c.ip_country from public.user_country c
  where c.user_id = any (public.my_user_ids())
  order by c.country_set_at desc nulls last
  limit 1
$$;
revoke all on function public.my_country() from public, anon;
grant execute on function public.my_country() to authenticated;

-- The server records the sign-in's IP country (api/geo, service role only).
create or replace function public.record_ip_country(p_auth_uid uuid, p_country text)
returns void
language plpgsql security definer set search_path to '' as $$
declare
  c text := upper(trim(coalesce(p_country, '')));
begin
  if c !~ '^[A-Z]{2}$' then return; end if;
  insert into public.user_country (user_id, ip_country, ip_country_at)
    select u.id, c, now() from public.users u where u.auth_uid = p_auth_uid
  on conflict (user_id) do update set ip_country = excluded.ip_country, ip_country_at = excluded.ip_country_at;
end;
$$;
revoke all on function public.record_ip_country(uuid, text) from public, anon, authenticated;
