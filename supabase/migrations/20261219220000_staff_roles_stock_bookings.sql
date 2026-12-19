-- Business → roles (19 Dec): what staff can do on their own phones, checked
-- by the database (each staff_* function checks an active staff row).
--
--                      Manager   Cashier
--   See products/stock    ✓         ✓
--   Delivery, count…      ✓         -
--   See bookings          ✓         ✓
--   Mark arrived / done   ✓         ✓
--
-- The owner's stock functions and the manager's share one body
-- (business_item_stock_change_as / business_item_count_as), which only
-- these definer functions can call.

-- The caller's role at a business: 'manager', 'cashier' or null.
create or replace function public.staff_role_at(p_owner uuid)
returns text language sql stable security definer set search_path = '' as $$
  select b.role from public.business_staff b
   where b.owner_auth_uid = p_owner and b.staff_auth_uid = auth.uid() and b.status = 'active'
   limit 1
$$;
revoke all on function public.staff_role_at(uuid) from public, anon;
grant execute on function public.staff_role_at(uuid) to authenticated;

-- ── Stock: one body ────────────────────────────────────────────────────────
create or replace function public.business_item_stock_change_as(p_owner uuid, p_id uuid, p_qty numeric, p_reason text, p_note text, p_unit_cost numeric)
returns numeric language plpgsql security definer set search_path = '' as $$
declare v numeric;
begin
  if p_reason not in ('delivery', 'return', 'spoiled', 'edit') then raise exception 'Unknown reason'; end if;
  if p_qty is null or p_qty = 0 or abs(p_qty) > 100000000 then raise exception 'Enter how much'; end if;
  if p_reason in ('delivery', 'return') and p_qty < 0 then raise exception 'Enter how much came in'; end if;
  if p_reason = 'spoiled' and p_qty > 0 then p_qty := -p_qty; end if;
  if p_unit_cost is not null and (p_unit_cost < 0 or p_unit_cost > 1000000) then raise exception 'Check the price you paid'; end if;
  perform set_config('meshport.stock_reason', p_reason, true);
  perform set_config('meshport.stock_note', coalesce(left(trim(p_note), 140), ''), true);
  perform set_config('meshport.stock_cost', coalesce(p_unit_cost::text, ''), true);
  update public.business_items
     set stock = greatest(coalesce(stock, 0) + round(p_qty, 3), 0),
         cost_price = case when p_reason = 'delivery' and p_unit_cost is not null then p_unit_cost else cost_price end,
         updated_at = now()
   where id = p_id and owner_auth_uid = p_owner
  returning stock into v;
  if not found then raise exception 'Product not found'; end if;
  perform set_config('meshport.stock_reason', '', true);
  perform set_config('meshport.stock_note', '', true);
  perform set_config('meshport.stock_cost', '', true);
  return v;
end $$;
revoke all on function public.business_item_stock_change_as(uuid, uuid, numeric, text, text, numeric) from public, anon, authenticated;

create or replace function public.business_item_count_as(p_owner uuid, p_id uuid, p_count numeric, p_note text)
returns numeric language plpgsql security definer set search_path = '' as $$
declare v numeric; v_was numeric;
begin
  if p_count is null or p_count < 0 or p_count > 100000000 then raise exception 'Enter what you counted'; end if;
  select stock into v_was from public.business_items where id = p_id and owner_auth_uid = p_owner;
  if not found then raise exception 'Product not found'; end if;
  perform set_config('meshport.stock_reason', 'count', true);
  perform set_config('meshport.stock_note', coalesce(left(trim(p_note), 140), 'Counted · was ' || coalesce(trim(to_char(v_was, 'FM999999990.###')), 'not counted')), true);
  update public.business_items set stock = round(p_count, 3), updated_at = now()
   where id = p_id and owner_auth_uid = p_owner returning stock into v;
  if v_was is not distinct from round(p_count, 3) then
    insert into public.business_stock_moves (owner_auth_uid, item_id, qty, stock_after, reason, note)
    values (p_owner, p_id, 0, v, 'count', 'Counted · no change');
  end if;
  perform set_config('meshport.stock_reason', '', true);
  perform set_config('meshport.stock_note', '', true);
  return v;
end $$;
revoke all on function public.business_item_count_as(uuid, uuid, numeric, text) from public, anon, authenticated;

-- The owner's versions, now through the shared body.
create or replace function public.business_item_stock_change(p_id uuid, p_qty numeric, p_reason text, p_note text default null, p_unit_cost numeric default null)
returns numeric language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'Sign in first'; end if;
  return public.business_item_stock_change_as(auth.uid(), p_id, p_qty, p_reason, p_note, p_unit_cost);
end $$;

create or replace function public.business_item_count(p_id uuid, p_count numeric, p_note text default null)
returns numeric language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'Sign in first'; end if;
  return public.business_item_count_as(auth.uid(), p_id, p_count, p_note);
end $$;

-- ── Staff: products and stock ──────────────────────────────────────────────
create or replace function public.staff_items(p_owner uuid)
returns setof public.business_items language plpgsql stable security definer set search_path = '' as $$
begin
  if public.staff_role_at(p_owner) is null then raise exception 'You don''t work here'; end if;
  return query select * from public.business_items i where i.owner_auth_uid = p_owner order by i.name limit 2000;
end $$;
revoke all on function public.staff_items(uuid) from public, anon;
grant execute on function public.staff_items(uuid) to authenticated;

create or replace function public.staff_item_stock_change(p_owner uuid, p_id uuid, p_qty numeric, p_reason text, p_note text default null, p_unit_cost numeric default null)
returns numeric language plpgsql security definer set search_path = '' as $$
begin
  if public.staff_role_at(p_owner) is distinct from 'manager' then raise exception 'Only a manager can change stock'; end if;
  return public.business_item_stock_change_as(p_owner, p_id, p_qty, p_reason, p_note, p_unit_cost);
end $$;
revoke all on function public.staff_item_stock_change(uuid, uuid, numeric, text, text, numeric) from public, anon;
grant execute on function public.staff_item_stock_change(uuid, uuid, numeric, text, text, numeric) to authenticated;

create or replace function public.staff_item_count(p_owner uuid, p_id uuid, p_count numeric, p_note text default null)
returns numeric language plpgsql security definer set search_path = '' as $$
begin
  if public.staff_role_at(p_owner) is distinct from 'manager' then raise exception 'Only a manager can count stock'; end if;
  return public.business_item_count_as(p_owner, p_id, p_count, p_note);
end $$;
revoke all on function public.staff_item_count(uuid, uuid, numeric, text) from public, anon;
grant execute on function public.staff_item_count(uuid, uuid, numeric, text) to authenticated;

-- ── Staff: bookings ────────────────────────────────────────────────────────
-- A staff member with a store sees that store's bookings (and unassigned ones).
create or replace function public.staff_bookings(p_owner uuid, p_from timestamptz, p_to timestamptz)
returns setof public.business_bookings language plpgsql stable security definer set search_path = '' as $$
declare v_store uuid;
begin
  if public.staff_role_at(p_owner) is null then raise exception 'You don''t work here'; end if;
  select b.store_id into v_store from public.business_staff b where b.owner_auth_uid = p_owner and b.staff_auth_uid = auth.uid() and b.status = 'active';
  return query select * from public.business_bookings k
   where k.owner_auth_uid = p_owner and k.starts_at < p_to and k.ends_at > p_from
     and (v_store is null or k.store_id is null or k.store_id = v_store)
   order by k.starts_at limit 500;
end $$;
revoke all on function public.staff_bookings(uuid, timestamptz, timestamptz) from public, anon;
grant execute on function public.staff_bookings(uuid, timestamptz, timestamptz) to authenticated;

create or replace function public.staff_booking_status(p_owner uuid, p_id uuid, p_status text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if public.staff_role_at(p_owner) is null then raise exception 'You don''t work here'; end if;
  if p_status not in ('arrived', 'done', 'no_show') then raise exception 'Staff can mark arrived, done or no-show'; end if;
  update public.business_bookings set status = p_status, updated_at = now() where id = p_id and owner_auth_uid = p_owner;
  if not found then raise exception 'Booking not found'; end if;
end $$;
revoke all on function public.staff_booking_status(uuid, uuid, text) from public, anon;
grant execute on function public.staff_booking_status(uuid, uuid, text) to authenticated;
