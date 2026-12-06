-- Shop page: list every outlet of the business (7 Dec 2026).
-- shop_extras gains `outlets`: each store's id, public name, address and
-- location - following that store's own location setting, as for the store
-- itself (hidden: no map and no address; area: a rounded point; exact: the pin).
create or replace function public.shop_extras(p_username text, p_store uuid default null)
returns jsonb language plpgsql stable security definer set search_path to '' as $function$
declare o uuid := public.shop_owner_of(p_username); s record; avg_stars numeric; n int; offers jsonb; loc jsonb; outlets jsonb;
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
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', b.id,
           'name', nullif(trim(coalesce(b.public_name, '')), ''),
           'main', b.is_default,
           'address', case when b.location_visibility <> 'hidden' then nullif(trim(coalesce(b.address, '')), '') end,
           'location', case
             when b.lat is null or b.location_visibility = 'hidden' then null
             when b.location_visibility = 'area' then jsonb_build_object('lat', round(round(b.lat::numeric * 200) / 200, 3), 'lng', round(round(b.lng::numeric * 200) / 200, 3), 'approx', true)
             else jsonb_build_object('lat', round(b.lat::numeric, 6), 'lng', round(b.lng::numeric, 6), 'approx', false) end)
         order by b.is_default desc, (nullif(trim(coalesce(b.public_name, '')), '') is null), lower(b.public_name), b.created_at), '[]'::jsonb)
    into outlets
    from (select * from public.business_stores x where x.owner_auth_uid = o order by x.is_default desc, x.created_at limit 50) b;
  return jsonb_build_object('rating', jsonb_build_object('avg', coalesce(avg_stars, 0), 'count', n), 'offers', offers, 'location', loc,
    'address', case when s.location_visibility = 'hidden' then null else nullif(trim(coalesce(s.address, '')), '') end,
    'outlets', outlets);
end $function$;
