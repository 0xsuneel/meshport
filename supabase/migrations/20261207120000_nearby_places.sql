-- Nearby (7 Dec 2026): find MeshPort shops near you on a map, by category.
--
-- Listed: stores of approved businesses that have set a pin, whose location
-- isn't Hidden and whose owner hasn't turned off "Show in Nearby" (on by
-- default). What a customer gets is public only: name, category, street address (exact pins only),
-- the pin (rounded to ~500 m for "Area only"), rating and contact number -
-- never a username, wallet or the owner's id.

alter table public.business_stores add column if not exists show_in_nearby boolean not null default true;

-- "Places you've paid" looks payments up by customer.
create index if not exists merchant_payments_customer on public.merchant_payments (customer_user_id, created_at desc);

-- Every listed store with what Nearby shows. Internal: only the functions below call it.
create or replace function public.nearby_listed()
returns table (store_id uuid, owner uuid, name text, category text, address text, lat double precision, lng double precision,
               approx boolean, phone text, rating_avg numeric, rating_count int, main boolean, branches int)
language sql stable set search_path to '' as $$
  select b.id, b.owner_auth_uid,
         coalesce(nullif(trim(b.public_name), ''), nullif(trim(u.store_name), ''), a.business_name, 'Shop'),
         coalesce(nullif(trim(b.type), ''), nullif(trim(a.business_type), ''), 'shop.general'),
         case when b.location_visibility = 'exact' then nullif(trim(coalesce(b.address, '')), '') end,  -- Area only: no street address
         case when b.location_visibility = 'area' then round(round(b.lat::numeric * 200) / 200, 3)::double precision else round(b.lat::numeric, 6)::double precision end,
         case when b.location_visibility = 'area' then round(round(b.lng::numeric * 200) / 200, 3)::double precision else round(b.lng::numeric, 6)::double precision end,
         b.location_visibility = 'area',
         nullif(trim(coalesce(u.shop_contact, '')), ''),
         r.avg, coalesce(r.n, 0), b.is_default,
         (count(*) over (partition by b.owner_auth_uid))::int
    from public.business_stores b
    join lateral (select m.business_name, m.business_type from public.merchant_applications m
                   where m.auth_uid = b.owner_auth_uid and m.status = 'approved' order by m.created_at desc limit 1) a on true
    left join public.users u on u.auth_uid = b.owner_auth_uid
    left join lateral (select round(avg(x.stars)::numeric, 1) as avg, count(*)::int as n from public.shop_reviews x
                        where x.owner_auth_uid = b.owner_auth_uid and not x.hidden) r on true
   where b.lat is not null and b.lng is not null and b.location_visibility <> 'hidden' and b.show_in_nearby
$$;
revoke execute on function public.nearby_listed() from anon, authenticated, public;

-- Straight-line metres.
create or replace function public.nearby_meters(a_lat double precision, a_lng double precision, b_lat double precision, b_lng double precision)
returns double precision language sql immutable set search_path to '' as $$
  select case when a_lat is null or a_lng is null then null else
    2 * 6371000 * asin(least(1, sqrt(power(sin(radians(b_lat - a_lat) / 2), 2)
      + cos(radians(a_lat)) * cos(radians(b_lat)) * power(sin(radians(b_lng - a_lng) / 2), 2)))) end
$$;

-- Places in the map's view (a box up to 2 degrees wide), nearest to (p_lat, p_lng) first.
-- p_categories: category ids ("health" or "health.hospital"); p_query: words in the name.
-- With both, a place matches either (typing "hospital" finds Hospitals and "City Hospital").
create or replace function public.nearby_places(
  p_south double precision, p_west double precision, p_north double precision, p_east double precision,
  p_lat double precision default null, p_lng double precision default null,
  p_categories text[] default null, p_query text default null, p_limit int default 80)
returns jsonb language plpgsql stable security definer set search_path to '' as $function$
declare
  q text := nullif(replace(replace(replace(left(trim(coalesce(p_query, '')), 60), '\', '\\'), '%', '\%'), '_', '\_'), '');
  cats text[] := case when cardinality(p_categories) > 0 then p_categories[1:40] end;
  clat double precision := coalesce(p_lat, (p_south + p_north) / 2);
  clng double precision := coalesce(p_lng, (p_west + p_east) / 2);
begin
  if p_south is null or p_north is null or p_west is null or p_east is null
     or p_north - p_south > 2 or p_east - p_west > 2 or p_north < p_south or p_east < p_west then
    return '[]'::jsonb;
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object('id', s.store_id, 'name', s.name, 'category', s.category, 'address', s.address,
             'lat', s.lat, 'lng', s.lng, 'approx', s.approx, 'phone', s.phone, 'main', s.main, 'branches', s.branches,
             'rating', jsonb_build_object('avg', coalesce(s.rating_avg, 0), 'count', s.rating_count),
             'paid', auth.uid() is not null and public.has_paid_shop(s.owner),
             'meters', round(s.d)) order by s.d)
      from (select l.*, public.nearby_meters(clat, clng, l.lat, l.lng) as d
              from public.nearby_listed() l
             where l.lat between p_south and p_north and l.lng between p_west and p_east
               and (case
                      when q is not null and cats is not null then
                        l.name ilike '%' || q || '%' or exists (select 1 from unnest(cats) c where l.category = c or l.category like c || '.%')
                      when q is not null then l.name ilike '%' || q || '%'
                      when cats is not null then exists (select 1 from unnest(cats) c where l.category = c or l.category like c || '.%')
                      else true end)
             order by d limit least(greatest(coalesce(p_limit, 80), 1), 150)) s), '[]'::jsonb);
end $function$;

-- A place and its business's other listed branches (the place first, then nearest to it).
create or replace function public.nearby_place(p_store uuid)
returns jsonb language plpgsql stable security definer set search_path to '' as $function$
declare me record;
begin
  select * into me from public.nearby_listed() l where l.store_id = p_store;
  if me.store_id is null then return null; end if;
  return (
    select jsonb_agg(jsonb_build_object('id', s.store_id, 'name', s.name, 'category', s.category, 'address', s.address,
             'lat', s.lat, 'lng', s.lng, 'approx', s.approx, 'phone', s.phone, 'main', s.main, 'branches', s.branches,
             'rating', jsonb_build_object('avg', coalesce(s.rating_avg, 0), 'count', s.rating_count),
             'paid', auth.uid() is not null and public.has_paid_shop(s.owner), 'meters', null) order by s.store_id <> p_store, s.d)
      from (select l.*, public.nearby_meters(me.lat, me.lng, l.lat, l.lng) as d
              from public.nearby_listed() l where l.owner = me.owner limit 50) s);
end $function$;

-- Businesses the signed-in customer has paid that are on the map: each one's
-- store they paid at most recently (or its main store), newest first.
create or replace function public.nearby_paid_places()
returns jsonb language plpgsql stable security definer set search_path to '' as $function$
declare me_id text;
begin
  select u.id::text into me_id from public.users u where u.auth_uid = auth.uid() limit 1;
  if me_id is null then return '[]'::jsonb; end if;
  return coalesce((
    with paid as (
      select coalesce(i.merchant_auth_uid, o.auth_uid) as owner, i.store_id, max(mp.created_at) as last_at
        from public.merchant_payments mp
        left join public.merchant_payment_intents i on i.id = mp.intent_id
        left join public.users o on i.merchant_auth_uid is null and lower(o.wallet_address) = mp.merchant_wallet
       where mp.customer_user_id = me_id and mp.status = 'confirmed' and coalesce(mp.screen_flag, '') = ''
       group by 1, 2),
    picked as (
      select distinct on (l.owner) l.*, max(p.last_at) over (partition by l.owner) as last_at
        from paid p join public.nearby_listed() l on l.owner = p.owner
       where p.owner is not null and p.owner <> auth.uid()
       order by l.owner, (l.store_id = p.store_id) desc, p.last_at desc, l.main desc),
    top as (select * from picked order by last_at desc limit 20)
    select jsonb_agg(jsonb_build_object('id', s.store_id, 'name', s.name, 'category', s.category, 'address', s.address,
             'lat', s.lat, 'lng', s.lng, 'approx', s.approx, 'phone', s.phone, 'main', s.main, 'branches', s.branches,
             'rating', jsonb_build_object('avg', coalesce(s.rating_avg, 0), 'count', s.rating_count),
             'paid', true, 'meters', null, 'lastPaid', s.last_at) order by s.last_at desc)
      from top s), '[]'::jsonb);
end $function$;

revoke execute on function public.nearby_places(double precision, double precision, double precision, double precision, double precision, double precision, text[], text, int) from public;
revoke execute on function public.nearby_place(uuid) from public;
revoke execute on function public.nearby_paid_places() from anon, public;
grant execute on function public.nearby_places(double precision, double precision, double precision, double precision, double precision, double precision, text[], text, int) to anon, authenticated;
grant execute on function public.nearby_place(uuid) to anon, authenticated;
grant execute on function public.nearby_paid_places() to authenticated;
