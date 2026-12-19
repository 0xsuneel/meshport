-- Business → Close the day (19 Dec): at closing the owner counts the cash
-- drawer; MeshPort saves the day's takings by method, the cash it expected
-- (opening cash + cash sales + credit repaid in cash) and what was counted.
-- One close per store per day; closing again the same day replaces it.

create table if not exists public.business_day_closes (
  id              uuid primary key default gen_random_uuid(),
  owner_auth_uid  uuid not null default auth.uid(),
  store_id        uuid references public.business_stores(id) on delete set null,
  day             date not null,
  opening_cash    numeric(18,2) not null default 0 check (opening_cash >= 0 and opening_cash <= 100000000),
  expected_cash   numeric(18,2) not null check (expected_cash >= -100000000 and expected_cash <= 100000000),
  counted_cash    numeric(18,2) not null check (counted_cash >= 0 and counted_cash <= 100000000),
  note            text check (note is null or char_length(note) <= 280),
  summary         jsonb not null default '{}'::jsonb check (pg_column_size(summary) <= 8000),
  closed_by       uuid default auth.uid(),
  created_at      timestamptz not null default now()
);

create unique index if not exists business_day_closes_one_per_day
  on public.business_day_closes (owner_auth_uid, coalesce(store_id, '00000000-0000-0000-0000-000000000000'::uuid), day);
create index if not exists business_day_closes_owner_day on public.business_day_closes (owner_auth_uid, day desc);

alter table public.business_day_closes enable row level security;
drop policy if exists business_day_closes_read on public.business_day_closes;
create policy business_day_closes_read on public.business_day_closes for select to authenticated
  using (owner_auth_uid = (select auth.uid()));
revoke insert, update, delete on public.business_day_closes from anon, authenticated;
grant select on public.business_day_closes to authenticated;

-- Save (or replace) the day's close.
create or replace function public.business_day_close(
  p_store_id uuid, p_day date, p_opening numeric, p_expected numeric, p_counted numeric, p_note text, p_summary jsonb)
returns public.business_day_closes language plpgsql security definer set search_path = '' as $$
declare r public.business_day_closes;
begin
  if auth.uid() is null then raise exception 'Sign in first'; end if;
  if p_day is null or p_day > current_date + 1 or p_day < current_date - 31 then raise exception 'Pick a day in the last month'; end if;
  if p_counted is null or p_counted < 0 then raise exception 'Enter the cash you counted'; end if;
  if p_store_id is not null and not exists (select 1 from public.business_stores s where s.id = p_store_id and s.owner_auth_uid = auth.uid()) then
    raise exception 'Store not found';
  end if;
  delete from public.business_day_closes c
   where c.owner_auth_uid = auth.uid() and c.day = p_day and c.store_id is not distinct from p_store_id;
  insert into public.business_day_closes (owner_auth_uid, store_id, day, opening_cash, expected_cash, counted_cash, note, summary)
  values (auth.uid(), p_store_id, p_day, round(coalesce(p_opening, 0), 2), round(coalesce(p_expected, 0), 2), round(p_counted, 2),
          nullif(btrim(coalesce(p_note, '')), ''), coalesce(p_summary, '{}'::jsonb))
  returning * into r;
  return r;
end $$;
revoke all on function public.business_day_close(uuid, date, numeric, numeric, numeric, text, jsonb) from public, anon;
grant execute on function public.business_day_close(uuid, date, numeric, numeric, numeric, text, jsonb) to authenticated;
