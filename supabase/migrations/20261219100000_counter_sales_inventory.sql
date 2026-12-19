-- Business → Shop counter (19 Dec): stock, purchase prices, counter sales
-- with split payments, and credit recovered kept apart from sales.
--
--   * Products (business_items) get a unit, a purchase price, a stock count
--     and a low-stock level. stock null = not tracked.
--   * A counter sale (business_sales) is recorded once it's paid: by cash,
--     card, USDC (a paid MeshPort bill), other, on credit, or split across
--     them. Recording it takes the items out of stock, and any part on
--     credit goes into the customer's credit book.
--   * A credit book payment says how it came (cash, card, USDC, other), so
--     the counter can show money recovered from credit apart from sales -
--     a repaid credit is not a second sale.

-- ── Products: unit, purchase price, stock ──────────────────────────────────
alter table public.business_items
  add column if not exists unit         text not null default 'pc',
  add column if not exists cost_price   numeric(18,6),
  add column if not exists stock        numeric(18,3),
  add column if not exists low_stock_at numeric(18,3);

do $$ begin
  alter table public.business_items add constraint business_items_unit_chk
    check (unit in ('pc', 'kg', 'g', 'l', 'ml', 'dozen', 'pack', 'box', 'm'));
exception when duplicate_object then null; end $$;
do $$ begin
  alter table public.business_items add constraint business_items_cost_chk
    check (cost_price is null or (cost_price >= 0 and cost_price <= 1000000));
exception when duplicate_object then null; end $$;
do $$ begin
  alter table public.business_items add constraint business_items_stock_chk
    check ((stock is null or (stock >= 0 and stock <= 100000000))
       and (low_stock_at is null or (low_stock_at >= 0 and low_stock_at <= 100000000)));
exception when duplicate_object then null; end $$;

-- Add stock (a delivery) or take it off (a correction), in one step so two
-- phones adding at once both count. Starts tracking an untracked product.
create or replace function public.business_item_add_stock(p_id uuid, p_qty numeric)
returns numeric language plpgsql security definer set search_path = '' as $$
declare v numeric;
begin
  if auth.uid() is null then raise exception 'Sign in first'; end if;
  if p_qty is null or p_qty = 0 or abs(p_qty) > 100000000 then raise exception 'Enter how much'; end if;
  update public.business_items
     set stock = greatest(coalesce(stock, 0) + round(p_qty, 3), 0), updated_at = now()
   where id = p_id and owner_auth_uid = auth.uid()
  returning stock into v;
  if not found then raise exception 'Product not found'; end if;
  return v;
end $$;
revoke all on function public.business_item_add_stock(uuid, numeric) from public, anon;
grant execute on function public.business_item_add_stock(uuid, numeric) to authenticated;

-- ── Counter sales ──────────────────────────────────────────────────────────
create table if not exists public.business_sales (
  id               uuid primary key default gen_random_uuid(),
  owner_auth_uid   uuid not null default auth.uid(),
  sale_no          integer not null,
  store_id         uuid references public.business_stores(id) on delete set null,
  customer_id      uuid references public.business_ledger_customers(id) on delete set null,
  customer_name    text check (customer_name is null or char_length(customer_name) <= 80),
  -- [{ item_id, name, qty, unit, price, cost, total }] as sold (prices of the day)
  items            jsonb not null,
  subtotal         numeric(18,2) not null,
  discount_type    text check (discount_type is null or discount_type in ('percent', 'amount')),
  discount_value   numeric(18,2),
  discount_amount  numeric(18,2) not null default 0,
  total            numeric(18,2) not null check (total >= 0),
  -- Purchase cost of the items that have one; cost_known = every item had one.
  cost_total       numeric(18,2) not null default 0,
  cost_known       boolean not null default false,
  paid_cash        numeric(18,2) not null default 0 check (paid_cash >= 0),
  paid_card        numeric(18,2) not null default 0 check (paid_card >= 0),
  paid_usdc        numeric(18,2) not null default 0 check (paid_usdc >= 0),
  paid_other       numeric(18,2) not null default 0 check (paid_other >= 0),
  on_credit        numeric(18,2) not null default 0 check (on_credit >= 0),
  cash_received    numeric(18,2) check (cash_received is null or cash_received >= 0),
  change_given     numeric(18,2) not null default 0 check (change_given >= 0),
  usdc_code        text,
  note             text check (note is null or char_length(note) <= 140),
  status           text not null default 'completed' check (status in ('completed', 'voided')),
  voided_at        timestamptz,
  created_at       timestamptz not null default now(),
  unique (owner_auth_uid, sale_no)
);
create index if not exists business_sales_owner_time_idx on public.business_sales (owner_auth_uid, created_at desc);
-- One USDC payment pays one sale.
create unique index if not exists business_sales_usdc_code_uq on public.business_sales (usdc_code) where usdc_code is not null;
alter table public.business_sales enable row level security;
drop policy if exists business_sales_read on public.business_sales;
create policy business_sales_read on public.business_sales for select to authenticated using (owner_auth_uid = auth.uid());
-- Written only by business_sale_record / business_sale_void.

-- ── Credit book: how a payment came, and the sale a credit is from ─────────
alter table public.business_ledger_entries
  add column if not exists method  text,
  add column if not exists sale_id uuid references public.business_sales(id) on delete set null;
do $$ begin
  alter table public.business_ledger_entries add constraint business_ledger_entries_method_chk
    check (method is null or (kind = 'payment' and method in ('cash', 'card', 'usdc', 'other')));
exception when duplicate_object then null; end $$;
create index if not exists business_ledger_entries_sale_idx on public.business_ledger_entries (sale_id) where sale_id is not null;

-- A pay link paid from the credit book came in USDC.
create or replace function public.ledger_enter_payment()
returns trigger language plpgsql security definer set search_path to '' as $function$
begin
  if new.ledger_customer_id is not null and new.received_amount > coalesce(old.received_amount, 0)
     and exists (select 1 from public.business_ledger_customers c where c.id = new.ledger_customer_id and c.owner_auth_uid = new.merchant_auth_uid) then
    insert into public.business_ledger_entries (owner_auth_uid, customer_id, kind, amount, note, intent_id, method)
    values (new.merchant_auth_uid, new.ledger_customer_id, 'payment', new.received_amount - coalesce(old.received_amount, 0),
            'Paid by MeshPort', new.id, 'usdc');
  end if;
  return new;
end $function$;

-- Record a counter sale. p = {
--   items: [{ item_id?, name, qty, price }], discount_type?, discount_value?,
--   customer_id?, customer_name?, store_id?, note?,
--   paid_cash, paid_card, paid_usdc, paid_other, on_credit,
--   cash_received?, usdc_code? }
-- The server works out every total; the payments must add up to it.
create or replace function public.business_sale_record(p jsonb)
returns public.business_sales
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  it jsonb;
  v_items jsonb := '[]'::jsonb;
  v_item public.business_items%rowtype;
  v_qty numeric; v_price numeric; v_line numeric; v_cost numeric;
  v_name text; v_unit text;
  v_sub numeric := 0; v_cost_total numeric := 0; v_cost_known boolean := true;
  v_dtype text := nullif(p->>'discount_type', '');
  v_dval numeric := coalesce(nullif(p->>'discount_value', '')::numeric, 0);
  v_disc numeric := 0; v_total numeric;
  v_cash numeric := round(coalesce(nullif(p->>'paid_cash', '')::numeric, 0), 2);
  v_card numeric := round(coalesce(nullif(p->>'paid_card', '')::numeric, 0), 2);
  v_usdc numeric := round(coalesce(nullif(p->>'paid_usdc', '')::numeric, 0), 2);
  v_other numeric := round(coalesce(nullif(p->>'paid_other', '')::numeric, 0), 2);
  v_credit numeric := round(coalesce(nullif(p->>'on_credit', '')::numeric, 0), 2);
  v_recv numeric := round(nullif(p->>'cash_received', '')::numeric, 2);
  v_code text := nullif(trim(coalesce(p->>'usdc_code', '')), '');
  v_customer uuid := nullif(p->>'customer_id', '')::uuid;
  v_cname text := nullif(left(trim(coalesce(p->>'customer_name', '')), 80), '');
  v_store uuid := nullif(p->>'store_id', '')::uuid;
  v_no integer;
  v_row public.business_sales;
begin
  if v_uid is null then raise exception 'Sign in first'; end if;
  if jsonb_typeof(p->'items') <> 'array' or jsonb_array_length(p->'items') = 0 then raise exception 'Add at least one item'; end if;
  if jsonb_array_length(p->'items') > 100 then raise exception 'At most 100 items in one sale'; end if;
  if least(v_cash, v_card, v_usdc, v_other, v_credit) < 0 then raise exception 'A payment can''t be below zero'; end if;

  if v_customer is not null then
    select c.name into v_name from public.business_ledger_customers c where c.id = v_customer and c.owner_auth_uid = v_uid;
    if not found then raise exception 'Customer not found'; end if;
    v_cname := coalesce(v_cname, v_name);
  end if;
  if v_store is not null and not exists (select 1 from public.business_stores s where s.id = v_store and s.owner_auth_uid = v_uid) then
    v_store := null;
  end if;

  -- Items: prices as charged; unit and purchase cost from the saved product.
  for it in select * from jsonb_array_elements(p->'items') loop
    v_qty := round(coalesce(nullif(it->>'qty', '')::numeric, 0), 3);
    v_price := round(coalesce(nullif(it->>'price', '')::numeric, -1), 2);
    v_name := left(trim(coalesce(it->>'name', '')), 80);
    if v_qty <= 0 or v_qty > 100000 then raise exception 'Check the quantity of %', coalesce(nullif(v_name, ''), 'an item'); end if;
    if v_price < 0 or v_price > 1000000 then raise exception 'Check the price of %', coalesce(nullif(v_name, ''), 'an item'); end if;
    v_unit := 'pc'; v_cost := null; v_item := null;
    if nullif(it->>'item_id', '') is not null then
      select * into v_item from public.business_items bi where bi.id = (it->>'item_id')::uuid and bi.owner_auth_uid = v_uid for update;
      if found then
        v_name := coalesce(nullif(v_name, ''), v_item.name);
        v_unit := v_item.unit;
        v_cost := v_item.cost_price;
        -- Out of stock: the sale still goes through (the count is often
        -- behind the shelf); stock stops at zero.
        if v_item.stock is not null then
          update public.business_items set stock = greatest(stock - v_qty, 0), used_count = used_count + 1, updated_at = now() where id = v_item.id;
        else
          update public.business_items set used_count = used_count + 1, updated_at = now() where id = v_item.id;
        end if;
      end if;
    end if;
    if v_name = '' then raise exception 'Every item needs a name'; end if;
    v_line := round(v_qty * v_price, 2);
    v_sub := v_sub + v_line;
    if v_cost is null then v_cost_known := false; else v_cost_total := v_cost_total + round(v_qty * v_cost, 2); end if;
    v_items := v_items || jsonb_build_object('item_id', v_item.id, 'name', v_name, 'qty', v_qty, 'unit', v_unit,
                                             'price', v_price, 'cost', v_cost, 'total', v_line);
  end loop;

  if v_dtype = 'percent' then
    if v_dval < 0 or v_dval > 100 then raise exception 'A discount is 0 to 100%%'; end if;
    v_disc := round(v_sub * v_dval / 100, 2);
  elsif v_dtype = 'amount' then
    if v_dval < 0 or v_dval > v_sub then raise exception 'The discount is more than the bill'; end if;
    v_disc := round(v_dval, 2);
  else
    v_dtype := null; v_dval := null;
  end if;
  if v_disc = 0 then v_dtype := null; v_dval := null; end if;
  v_total := v_sub - v_disc;

  if abs((v_cash + v_card + v_usdc + v_other + v_credit) - v_total) > 0.004 then
    raise exception 'The payments (%) don''t add up to the total (%)', v_cash + v_card + v_usdc + v_other + v_credit, v_total;
  end if;
  if v_credit > 0 and v_customer is null then raise exception 'Pick a customer to put this on credit'; end if;
  if v_recv is not null and v_recv < v_cash then raise exception 'Cash received is less than the cash part'; end if;

  -- USDC: a MeshPort bill of this business, paid in full, not used by another sale.
  if v_usdc > 0 then
    if v_code is null then raise exception 'The USDC payment is missing'; end if;
    if not exists (select 1 from public.merchant_payment_intents m
                    where m.code = v_code and m.merchant_auth_uid = v_uid and m.status = 'paid'
                      and coalesce(m.received_amount, 0) >= v_usdc - 0.004) then
      raise exception 'The USDC payment hasn''t arrived yet';
    end if;
    if exists (select 1 from public.business_sales s where s.usdc_code = v_code) then
      raise exception 'That USDC payment is already on another sale';
    end if;
  else
    v_code := null;
  end if;

  perform pg_advisory_xact_lock(hashtextextended('business_sales:' || v_uid::text, 0));
  select coalesce(max(s.sale_no), 0) + 1 into v_no from public.business_sales s where s.owner_auth_uid = v_uid;

  insert into public.business_sales (owner_auth_uid, sale_no, store_id, customer_id, customer_name, items, subtotal,
    discount_type, discount_value, discount_amount, total, cost_total, cost_known,
    paid_cash, paid_card, paid_usdc, paid_other, on_credit, cash_received, change_given, usdc_code, note)
  values (v_uid, v_no, v_store, v_customer, v_cname, v_items, v_sub,
    v_dtype, v_dval, v_disc, v_total, v_cost_total, v_cost_known,
    v_cash, v_card, v_usdc, v_other, v_credit, v_recv, case when v_recv is null then 0 else v_recv - v_cash end, v_code,
    nullif(left(trim(coalesce(p->>'note', '')), 140), ''))
  returning * into v_row;

  if v_credit > 0 then
    insert into public.business_ledger_entries (owner_auth_uid, customer_id, kind, amount, note, sale_id)
    values (v_uid, v_customer, 'credit', v_credit, 'Sale #' || v_no, v_row.id);
  end if;
  return v_row;
end $$;
revoke all on function public.business_sale_record(jsonb) from public, anon;
grant execute on function public.business_sale_record(jsonb) to authenticated;

-- Void a sale (rung up by mistake, goods returned): items go back into
-- stock and its credit comes out of the credit book. Money paid by card or
-- USDC is refunded separately (Refund).
create or replace function public.business_sale_void(p_id uuid)
returns public.business_sales
language plpgsql security definer set search_path = '' as $$
declare v_row public.business_sales; it jsonb;
begin
  if auth.uid() is null then raise exception 'Sign in first'; end if;
  select * into v_row from public.business_sales s where s.id = p_id and s.owner_auth_uid = auth.uid() for update;
  if not found then raise exception 'Sale not found'; end if;
  if v_row.status = 'voided' then return v_row; end if;
  for it in select * from jsonb_array_elements(v_row.items) loop
    if nullif(it->>'item_id', '') is not null then
      update public.business_items set stock = stock + (it->>'qty')::numeric, updated_at = now()
       where id = (it->>'item_id')::uuid and owner_auth_uid = auth.uid() and stock is not null;
    end if;
  end loop;
  delete from public.business_ledger_entries e where e.sale_id = v_row.id and e.kind = 'credit' and e.owner_auth_uid = auth.uid();
  update public.business_sales set status = 'voided', voided_at = now() where id = v_row.id returning * into v_row;
  return v_row;
end $$;
revoke all on function public.business_sale_void(uuid) from public, anon;
grant execute on function public.business_sale_void(uuid) to authenticated;
