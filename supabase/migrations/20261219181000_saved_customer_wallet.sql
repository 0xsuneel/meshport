-- Business → Customers (19 Dec): a wallet with no MeshPort name, once you
-- name it in New payers, is saved with its address so its payments land on
-- that customer. One saved customer per wallet per shop.
alter table public.business_ledger_customers
  add column if not exists wallet text;
do $$ begin
  alter table public.business_ledger_customers add constraint business_ledger_customers_wallet_check
    check (wallet is null or wallet ~ '^0x[0-9a-f]{40}$');
exception when duplicate_object then null; end $$;
create unique index if not exists business_ledger_customers_wallet_uq
  on public.business_ledger_customers (owner_auth_uid, wallet) where wallet is not null;

create or replace function public.business_customer_clean()
returns trigger language plpgsql set search_path = '' as $$
begin
  new.username := nullif(lower(regexp_replace(regexp_replace(trim(coalesce(new.username, '')), '^@', ''), '\.arc$', '', 'i')), '');
  new.note := nullif(trim(coalesce(new.note, '')), '');
  new.wallet := nullif(lower(trim(coalesce(new.wallet, ''))), '');
  return new;
end $$;
drop trigger if exists business_customer_clean on public.business_ledger_customers;
create trigger business_customer_clean before insert or update of username, note, wallet on public.business_ledger_customers
  for each row execute function public.business_customer_clean();

-- A merge keeps the wallet too.
create or replace function public.business_customer_merge_into(p_keep uuid, p_drop uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare d public.business_ledger_customers;
begin
  select * into d from public.business_ledger_customers where id = p_drop;
  if not found then return; end if;
  update public.business_ledger_customers set username = null, wallet = null where id = p_drop;
  update public.business_ledger_customers k
     set contact  = coalesce(k.contact, d.contact),
         username = coalesce(k.username, d.username),
         wallet   = coalesce(k.wallet, d.wallet),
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
