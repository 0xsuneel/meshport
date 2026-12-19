-- Business → catalogue and stock (19 Dec): what each business sells, by its
-- business model (shop, food, appointments, invoices, bookings, recurring).
--
--   * business_items gets an icon (an emoji picked from the name, or the
--     owner's), a group (Fruits, Dairy, Hair…), a duration for services
--     (minutes) and a capacity for rooms and tickets.
--   * Every change to a product's stock is written to business_stock_moves:
--     sale, void, delivery, return, spoiled, count, edit - with who and when.
--     The reason comes from the RPC that changed it (meshport.stock_reason);
--     a counter sale's moves are labelled with the sale after it's saved.

alter table public.business_items
  add column if not exists icon         text,
  add column if not exists item_group   text,
  add column if not exists duration_min integer,
  add column if not exists capacity     integer;
do $$ begin
  alter table public.business_items add constraint business_items_icon_chk check (icon is null or char_length(icon) <= 16);
exception when duplicate_object then null; end $$;
do $$ begin
  alter table public.business_items add constraint business_items_group_chk check (item_group is null or char_length(item_group) <= 40);
exception when duplicate_object then null; end $$;
do $$ begin
  alter table public.business_items add constraint business_items_duration_chk check (duration_min is null or (duration_min > 0 and duration_min <= 1440));
exception when duplicate_object then null; end $$;
do $$ begin
  alter table public.business_items add constraint business_items_capacity_chk check (capacity is null or (capacity > 0 and capacity <= 100000));
exception when duplicate_object then null; end $$;

-- ── Stock history ──────────────────────────────────────────────────────────
create table if not exists public.business_stock_moves (
  id             uuid primary key default gen_random_uuid(),
  owner_auth_uid uuid not null,
  item_id        uuid not null references public.business_items(id) on delete cascade,
  qty            numeric(18,3) not null,
  stock_after    numeric(18,3),
  reason         text not null check (reason in ('sale', 'void', 'delivery', 'return', 'spoiled', 'count', 'edit')),
  note           text check (note is null or char_length(note) <= 140),
  unit_cost      numeric(18,6),
  sale_id        uuid references public.business_sales(id) on delete set null,
  by_auth_uid    uuid default auth.uid(),
  tx             bigint not null default txid_current(),
  created_at     timestamptz not null default now()
);
create index if not exists business_stock_moves_item_idx on public.business_stock_moves (item_id, created_at desc);
create index if not exists business_stock_moves_owner_idx on public.business_stock_moves (owner_auth_uid, created_at desc);
alter table public.business_stock_moves enable row level security;
drop policy if exists business_stock_moves_read on public.business_stock_moves;
create policy business_stock_moves_read on public.business_stock_moves for select to authenticated using (owner_auth_uid = auth.uid());
-- Written only by the trigger and RPCs below.

create or replace function public.business_item_log_stock()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  v_old numeric := coalesce(old.stock, 0);
  v_new numeric := coalesce(new.stock, 0);
  v_reason text := nullif(current_setting('meshport.stock_reason', true), '');
  v_note text := nullif(current_setting('meshport.stock_note', true), '');
  v_cost numeric := nullif(current_setting('meshport.stock_cost', true), '')::numeric;
begin
  if new.stock is not distinct from old.stock then return new; end if;
  -- Tracking turned off: nothing moved.
  if new.stock is null then return new; end if;
  insert into public.business_stock_moves (owner_auth_uid, item_id, qty, stock_after, reason, note, unit_cost)
  values (new.owner_auth_uid, new.id, round(v_new - v_old, 3), new.stock, coalesce(v_reason, 'edit'), left(v_note, 140), v_cost);
  return new;
end $$;
drop trigger if exists business_item_log_stock on public.business_items;
create trigger business_item_log_stock after update of stock on public.business_items
  for each row execute function public.business_item_log_stock();

-- Tracking starts with a count (a new product with stock, or stock turned on).
create or replace function public.business_item_log_first_stock()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.stock is not null then
    insert into public.business_stock_moves (owner_auth_uid, item_id, qty, stock_after, reason, note)
    values (new.owner_auth_uid, new.id, new.stock, new.stock, 'count', 'Starting stock');
  end if;
  return new;
end $$;
drop trigger if exists business_item_log_first_stock on public.business_items;
create trigger business_item_log_first_stock after insert on public.business_items
  for each row execute function public.business_item_log_first_stock();

-- A counter sale (or its void) changed stock in this transaction: label those moves.
create or replace function public.business_sale_label_moves()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    update public.business_stock_moves set reason = 'sale', sale_id = new.id, note = coalesce(note, 'Sale #' || new.sale_no)
     where tx = txid_current() and owner_auth_uid = new.owner_auth_uid and reason = 'edit' and sale_id is null;
  elsif new.status = 'voided' and old.status <> 'voided' then
    update public.business_stock_moves set reason = 'void', sale_id = new.id, note = coalesce(note, 'Voided sale #' || new.sale_no)
     where tx = txid_current() and owner_auth_uid = new.owner_auth_uid and reason = 'edit' and sale_id is null;
  end if;
  return new;
end $$;
drop trigger if exists business_sale_label_moves on public.business_sales;
create trigger business_sale_label_moves after insert or update of status on public.business_sales
  for each row execute function public.business_sale_label_moves();

-- Change stock with a reason: delivery (+, with what you paid), return (+),
-- spoiled (−), or a correction. Returns the new count.
create or replace function public.business_item_stock_change(p_id uuid, p_qty numeric, p_reason text, p_note text default null, p_unit_cost numeric default null)
returns numeric language plpgsql security definer set search_path = '' as $$
declare v numeric;
begin
  if auth.uid() is null then raise exception 'Sign in first'; end if;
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
   where id = p_id and owner_auth_uid = auth.uid()
  returning stock into v;
  if not found then raise exception 'Product not found'; end if;
  perform set_config('meshport.stock_reason', '', true);
  perform set_config('meshport.stock_note', '', true);
  perform set_config('meshport.stock_cost', '', true);
  return v;
end $$;
revoke all on function public.business_item_stock_change(uuid, numeric, text, text, numeric) from public, anon;
grant execute on function public.business_item_stock_change(uuid, numeric, text, text, numeric) to authenticated;

-- A stock count: what's really there. The difference is saved as a correction.
create or replace function public.business_item_count(p_id uuid, p_count numeric, p_note text default null)
returns numeric language plpgsql security definer set search_path = '' as $$
declare v numeric; v_was numeric;
begin
  if auth.uid() is null then raise exception 'Sign in first'; end if;
  if p_count is null or p_count < 0 or p_count > 100000000 then raise exception 'Enter what you counted'; end if;
  select stock into v_was from public.business_items where id = p_id and owner_auth_uid = auth.uid();
  if not found then raise exception 'Product not found'; end if;
  perform set_config('meshport.stock_reason', 'count', true);
  perform set_config('meshport.stock_note', coalesce(left(trim(p_note), 140), 'Counted · was ' || coalesce(trim(to_char(v_was, 'FM999999990.###')), 'not counted')), true);
  update public.business_items set stock = round(p_count, 3), updated_at = now()
   where id = p_id and owner_auth_uid = auth.uid() returning stock into v;
  -- Same number as before: still worth a line (the count was checked).
  if v_was is not distinct from round(p_count, 3) then
    insert into public.business_stock_moves (owner_auth_uid, item_id, qty, stock_after, reason, note)
    values (auth.uid(), p_id, 0, v, 'count', 'Counted · no change');
  end if;
  perform set_config('meshport.stock_reason', '', true);
  perform set_config('meshport.stock_note', '', true);
  return v;
end $$;
revoke all on function public.business_item_count(uuid, numeric, text) from public, anon;
grant execute on function public.business_item_count(uuid, numeric, text) to authenticated;

-- The old Add stock button is a delivery.
create or replace function public.business_item_add_stock(p_id uuid, p_qty numeric)
returns numeric language plpgsql security definer set search_path = '' as $$
begin
  return public.business_item_stock_change(p_id, abs(p_qty), case when p_qty < 0 then 'spoiled' else 'delivery' end, null, null);
end $$;
revoke all on function public.business_item_add_stock(uuid, numeric) from public, anon;
grant execute on function public.business_item_add_stock(uuid, numeric) to authenticated;
