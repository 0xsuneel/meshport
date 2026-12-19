-- Business → Customers (19 Dec): one saved record per customer, with or
-- without a MeshPort name. The saved record is the credit book customer
-- (business_ledger_customers); this adds what the Customers tab needs:
--
--   * A note on each customer (up to 200 characters).
--   * One saved customer per MeshPort name per shop. Duplicates already
--     saved are merged into the oldest first (sales, bills and credit move).
--   * Bills remember the saved customer (saved_customer_id), so a bill to
--     someone not on MeshPort shows on their page and in "Owes you".
--     Kept apart from ledger_customer_id, which is a credit book pay link
--     whose payment is entered in the credit book.
--   * business_customers_autosave: MeshPort users who pay you or get a bill
--     are saved automatically.
--   * business_customer_merge: one customer saved twice becomes one.

alter table public.business_ledger_customers
  add column if not exists note text;
do $$ begin
  alter table public.business_ledger_customers add constraint business_ledger_customers_note_check
    check (note is null or char_length(note) <= 200);
exception when duplicate_object then null; end $$;

alter table public.merchant_payment_intents
  add column if not exists saved_customer_id uuid references public.business_ledger_customers(id) on delete set null;
create index if not exists merchant_payment_intents_saved_customer_idx
  on public.merchant_payment_intents (saved_customer_id) where saved_customer_id is not null;

-- ── Merge: everything of p_drop moves to p_keep, then p_drop goes ──────────
-- Internal (no auth check): the public RPC below checks the owner.
create or replace function public.business_customer_merge_into(p_keep uuid, p_drop uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare d public.business_ledger_customers;
begin
  select * into d from public.business_ledger_customers where id = p_drop;
  if not found then return; end if;
  -- Free the MeshPort name first (one record per name).
  update public.business_ledger_customers set username = null where id = p_drop;
  update public.business_ledger_customers k
     set contact  = coalesce(k.contact, d.contact),
         username = coalesce(k.username, d.username),
         note     = coalesce(k.note, d.note),
         created_at = least(k.created_at, d.created_at)
   where k.id = p_keep;
  update public.business_ledger_entries set customer_id = p_keep where customer_id = p_drop;
  update public.business_sales set customer_id = p_keep where customer_id = p_drop;
  update public.merchant_payment_intents set ledger_customer_id = p_keep where ledger_customer_id = p_drop;
  update public.merchant_payment_intents set saved_customer_id = p_keep where saved_customer_id = p_drop;
  delete from public.business_ledger_customers where id = p_drop;
end $$;
revoke all on function public.business_customer_merge_into(uuid, uuid) from public, anon, authenticated;

-- Duplicates already saved: merge each into the oldest with that name.
do $$
declare r record;
begin
  update public.business_ledger_customers set username = lower(trim(username)) where username is not null and username <> lower(trim(username));
  update public.business_ledger_customers set username = null where username is not null and username = '';
  for r in
    select c.id as drop_id,
           first_value(c.id) over (partition by c.owner_auth_uid, c.username order by c.created_at, c.id) as keep_id
      from public.business_ledger_customers c
     where c.username is not null
  loop
    if r.drop_id <> r.keep_id then perform public.business_customer_merge_into(r.keep_id, r.drop_id); end if;
  end loop;
end $$;

create unique index if not exists business_ledger_customers_username_uq
  on public.business_ledger_customers (owner_auth_uid, username) where username is not null;

-- MeshPort names are stored without "@" or ".arc", in lower case.
create or replace function public.business_customer_clean()
returns trigger language plpgsql set search_path = '' as $$
begin
  new.username := nullif(lower(regexp_replace(regexp_replace(trim(coalesce(new.username, '')), '^@', ''), '\.arc$', '', 'i')), '');
  new.note := nullif(trim(coalesce(new.note, '')), '');
  return new;
end $$;
drop trigger if exists business_customer_clean on public.business_ledger_customers;
create trigger business_customer_clean before insert or update of username, note on public.business_ledger_customers
  for each row execute function public.business_customer_clean();

-- A bill links only to one of the business's own saved customers.
create or replace function public.intent_saved_customer_check()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.saved_customer_id is not null and not exists (
    select 1 from public.business_ledger_customers c where c.id = new.saved_customer_id and c.owner_auth_uid = new.merchant_auth_uid) then
    new.saved_customer_id := null;
  end if;
  return new;
end $$;
drop trigger if exists intent_saved_customer_check on public.merchant_payment_intents;
create trigger intent_saved_customer_check before insert or update of saved_customer_id on public.merchant_payment_intents
  for each row execute function public.intent_saved_customer_check();

-- ── Save MeshPort customers automatically ──────────────────────────────────
-- Saves each name that isn't saved yet; returns how many were added.
create or replace function public.business_customers_autosave(p_usernames text[])
returns integer language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := auth.uid(); n integer;
begin
  if v_uid is null then raise exception 'Sign in first'; end if;
  if p_usernames is null or cardinality(p_usernames) = 0 then return 0; end if;
  if cardinality(p_usernames) > 500 then raise exception 'Too many at once'; end if;
  with u as (
    select distinct nullif(lower(regexp_replace(regexp_replace(trim(x), '^@', ''), '\.arc$', '', 'i')), '') as username
      from unnest(p_usernames) x
  )
  insert into public.business_ledger_customers (owner_auth_uid, name, username)
  select v_uid, left(u.username || '.arc', 80), u.username
    from u
   where u.username is not null and char_length(u.username) <= 40
  on conflict (owner_auth_uid, username) where username is not null do nothing;
  get diagnostics n = row_count;
  return n;
end $$;
revoke all on function public.business_customers_autosave(text[]) from public, anon;
grant execute on function public.business_customers_autosave(text[]) to authenticated;

-- ── Merge two of your saved customers ──────────────────────────────────────
create or replace function public.business_customer_merge(p_keep uuid, p_drop uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := auth.uid(); k public.business_ledger_customers; d public.business_ledger_customers;
begin
  if v_uid is null then raise exception 'Sign in first'; end if;
  if p_keep is null or p_drop is null or p_keep = p_drop then raise exception 'Pick two different customers'; end if;
  select * into k from public.business_ledger_customers where id = p_keep and owner_auth_uid = v_uid;
  select * into d from public.business_ledger_customers where id = p_drop and owner_auth_uid = v_uid;
  if k.id is null or d.id is null then raise exception 'Customer not found'; end if;
  if k.username is not null and d.username is not null and k.username <> d.username then
    raise exception 'They have different MeshPort names (%.arc and %.arc)', k.username, d.username;
  end if;
  perform public.business_customer_merge_into(p_keep, p_drop);
end $$;
revoke all on function public.business_customer_merge(uuid, uuid) from public, anon;
grant execute on function public.business_customer_merge(uuid, uuid) to authenticated;
