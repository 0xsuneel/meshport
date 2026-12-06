-- Profiles (6 Dec 2026): a bio, the country on show, finding people by name.
--   • users.bio: "About", up to 140 characters, anyone can read it (like the
--     name and photo). Set with set_my_bio.
--   • users.public_country: the person's country when they show it
--     (show_country, on by default); null when hidden. The country itself
--     stays in user_country, private.
--   • search_people: finds people by part of a username, name or store name
--     (2+ characters), 20 at most - for Chats search.
--   • public_business_profile: a business's category (from its approved
--     application) for its profile screen. Not the application's description:
--     that was written for MeshPort's review, not for customers - a business
--     tells customers about itself in its bio.

alter table public.users add column if not exists bio text;
alter table public.users add column if not exists bio_updated_at timestamptz;
alter table public.users add column if not exists public_country text;
alter table public.users drop constraint if exists users_bio_len;
alter table public.users add constraint users_bio_len check (bio is null or char_length(bio) <= 140);
alter table public.users drop constraint if exists users_public_country_check;
alter table public.users add constraint users_public_country_check check (public_country is null or public_country ~ '^[A-Z]{2}$');
grant select (bio, bio_updated_at, public_country) on public.users to anon, authenticated;

alter table public.user_country add column if not exists show_country boolean not null default true;

-- Keep users.public_country in step with the private row.
create or replace function public.user_country_publish()
returns trigger
language plpgsql security definer set search_path to '' as $$
begin
  update public.users set public_country = case when new.show_country then new.country else null end
   where id = new.user_id and public_country is distinct from (case when new.show_country then new.country else null end);
  return new;
end;
$$;
revoke all on function public.user_country_publish() from public, anon, authenticated;
drop trigger if exists user_country_publish on public.user_country;
create trigger user_country_publish after insert or update of country, show_country on public.user_country
  for each row execute function public.user_country_publish();
update public.users u set public_country = c.country
  from public.user_country c where c.user_id = u.id and c.show_country and c.country is not null;

-- Show or hide my country on my profile.
create or replace function public.set_show_country(p_show boolean)
returns void
language plpgsql security definer set search_path to '' as $$
begin
  if auth.uid() is null then raise exception 'not signed in'; end if;
  insert into public.user_country (user_id, show_country)
    select u, coalesce(p_show, true) from unnest(public.my_user_ids()) u
  on conflict (user_id) do update set show_country = excluded.show_country;
end;
$$;
revoke all on function public.set_show_country(boolean) from public, anon;
grant execute on function public.set_show_country(boolean) to authenticated;

-- my_country: also whether it's shown.
drop function if exists public.my_country();
create or replace function public.my_country()
returns table (country text, ip_country text, show_country boolean)
language sql stable security definer set search_path to '' as $$
  select c.country, c.ip_country, c.show_country from public.user_country c
  where c.user_id = any (public.my_user_ids())
  order by c.country_set_at desc nulls last
  limit 1
$$;
revoke all on function public.my_country() from public, anon;
grant execute on function public.my_country() to authenticated;

-- My bio (empty clears it). Line breaks become spaces; 140 characters.
create or replace function public.set_my_bio(p_bio text)
returns text
language plpgsql security definer set search_path to '' as $$
declare
  b text := nullif(btrim(regexp_replace(coalesce(p_bio, ''), '[[:cntrl:]]+', ' ', 'g')), '');
begin
  if auth.uid() is null then raise exception 'not signed in'; end if;
  if b is not null and char_length(b) > 140 then raise exception 'bio too long' using errcode = '22023'; end if;
  update public.users set bio = b, bio_updated_at = now() where id = any (public.my_user_ids());
  return b;
end;
$$;
revoke all on function public.set_my_bio(text) from public, anon;
grant execute on function public.set_my_bio(text) to authenticated;

-- People by part of a username, name or store name.
create or replace function public.search_people(p_q text)
returns table (id uuid, username text, display_name text, wallet_address text, avatar_url text, created_at timestamptz,
               account_type text, store_name text, bio text, public_country text)
language sql stable security definer set search_path to '' as $$
  with q as (
    select replace(replace(replace(lower(regexp_replace(btrim(coalesce(p_q, '')), '^@|\.arc$', '', 'g')), '\', '\\'), '%', '\%'), '_', '\_') as s
  )
  select u.id, u.username, u.display_name, u.wallet_address, u.avatar_url, u.created_at,
         u.account_type, u.store_name, u.bio, u.public_country
  from public.users u, q
  where auth.uid() is not null
    and char_length(q.s) >= 2
    and coalesce(u.wallet_address, '') <> '' and coalesce(u.username, '') <> ''
    and u.id <> all (public.my_user_ids())
    and (u.username ilike q.s || '%' or u.display_name ilike '%' || q.s || '%' or u.store_name ilike '%' || q.s || '%')
  order by (lower(u.username) = q.s) desc, (u.username ilike q.s || '%') desc, u.username
  limit 20
$$;
revoke all on function public.search_people(text) from public, anon;
grant execute on function public.search_people(text) to authenticated;

-- A business's public details (approved businesses only).
create or replace function public.public_business_profile(p_user uuid)
returns table (business_type text)
language sql stable security definer set search_path to '' as $$
  select a.business_type
  from public.merchant_applications a
  join public.users u on u.id = p_user and coalesce(u.account_type, '') = 'business'
  where a.status = 'approved' and (a.user_id::text = p_user::text or a.auth_uid = u.auth_uid)
  order by a.reviewed_at desc nulls last
  limit 1
$$;
revoke all on function public.public_business_profile(uuid) from public, anon;
grant execute on function public.public_business_profile(uuid) to authenticated;
