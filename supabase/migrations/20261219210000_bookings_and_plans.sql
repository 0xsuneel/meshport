-- Business → bookings and plans (19 Dec), by business model:
--
--   * Bookings (appointments: salons, clinics, garages; bookings: rooms,
--     tickets, seats): a customer, a service / room, when (start and end),
--     who serves them, how many, and its state - booked, arrived, done,
--     no-show or cancelled. Done can carry the counter sale it was paid by.
--   * Plans (recurring: fees, rent, memberships): a customer on a plan pays
--     an amount every week or month. Charging what's due adds it to their
--     credit book (Customers → Owes you, with reminders) and moves the next
--     due date on - one charge per period, even from two phones.

-- ── Bookings ───────────────────────────────────────────────────────────────
create table if not exists public.business_bookings (
  id              uuid primary key default gen_random_uuid(),
  owner_auth_uid  uuid not null default auth.uid(),
  store_id        uuid references public.business_stores(id) on delete set null,
  customer_id     uuid references public.business_ledger_customers(id) on delete set null,
  customer_name   text not null check (char_length(btrim(customer_name)) between 1 and 80),
  contact         text check (contact is null or char_length(contact) <= 80),
  item_id         uuid references public.business_items(id) on delete set null,
  item_name       text check (item_name is null or char_length(item_name) <= 80),
  starts_at       timestamptz not null,
  ends_at         timestamptz not null,
  party           integer not null default 1 check (party between 1 and 1000),
  staff_name      text check (staff_name is null or char_length(staff_name) <= 60),
  note            text check (note is null or char_length(note) <= 280),
  price           numeric(18,2) check (price is null or (price >= 0 and price <= 1000000)),
  status          text not null default 'booked' check (status in ('booked', 'arrived', 'done', 'no_show', 'cancelled')),
  sale_id         uuid references public.business_sales(id) on delete set null,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  check (ends_at > starts_at and ends_at <= starts_at + interval '60 days')
);
create index if not exists business_bookings_owner_start on public.business_bookings (owner_auth_uid, starts_at);

alter table public.business_bookings enable row level security;
drop policy if exists business_bookings_owner on public.business_bookings;
create policy business_bookings_owner on public.business_bookings for all to authenticated
  using (owner_auth_uid = (select auth.uid())) with check (owner_auth_uid = (select auth.uid()));
grant select, insert, update, delete on public.business_bookings to authenticated;

-- ── Plans ──────────────────────────────────────────────────────────────────
create table if not exists public.business_plan_members (
  id              uuid primary key default gen_random_uuid(),
  owner_auth_uid  uuid not null default auth.uid(),
  customer_id     uuid not null references public.business_ledger_customers(id) on delete cascade,
  item_id         uuid references public.business_items(id) on delete set null,
  plan_name       text not null check (char_length(btrim(plan_name)) between 1 and 80),
  amount          numeric(18,2) not null check (amount > 0 and amount <= 1000000),
  every           text not null default 'month' check (every in ('week', 'month')),
  next_due        date not null,
  active          boolean not null default true,
  last_charged_on date,
  created_at      timestamptz not null default now()
);
create index if not exists business_plan_members_owner on public.business_plan_members (owner_auth_uid, next_due);

alter table public.business_plan_members enable row level security;
drop policy if exists business_plan_members_owner on public.business_plan_members;
create policy business_plan_members_owner on public.business_plan_members for all to authenticated
  using (owner_auth_uid = (select auth.uid())) with check (owner_auth_uid = (select auth.uid()));
grant select, insert, update, delete on public.business_plan_members to authenticated;

-- Charge every plan due on or before today: a credit entry each, then the
-- next due date moves on one period. Returns how many were charged.
create or replace function public.business_plans_charge_due()
returns integer language plpgsql security definer set search_path = '' as $$
declare m record; n integer := 0;
begin
  if auth.uid() is null then raise exception 'Sign in first'; end if;
  for m in
    select * from public.business_plan_members
     where owner_auth_uid = auth.uid() and active and next_due <= current_date
       and exists (select 1 from public.business_ledger_customers c where c.id = customer_id and c.owner_auth_uid = auth.uid())
     for update skip locked
  loop
    insert into public.business_ledger_entries (owner_auth_uid, customer_id, kind, amount, note)
    values (auth.uid(), m.customer_id, 'credit', m.amount,
            left(m.plan_name || ' · ' || to_char(m.next_due, 'Mon DD'), 140));
    update public.business_plan_members
       set last_charged_on = m.next_due,
           next_due = (m.next_due + case when m.every = 'week' then interval '7 days' else interval '1 month' end)::date
     where id = m.id;
    n := n + 1;
  end loop;
  return n;
end $$;
revoke all on function public.business_plans_charge_due() from public, anon;
grant execute on function public.business_plans_charge_due() to authenticated;
