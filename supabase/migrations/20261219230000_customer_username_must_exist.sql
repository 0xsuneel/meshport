-- A saved customer's MeshPort name must be a real MeshPort account (19 Dec 2026).
-- Someone not on MeshPort is saved by their full name with no username; a
-- made-up "name.arc" is refused. Only checked when the username is set or
-- changed, so rows saved before this keep working until they are edited.
create or replace function public.business_ledger_customer_check_username()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.username is not null
     and (tg_op = 'INSERT' or new.username is distinct from old.username)
     and not exists (select 1 from public.users u where u.username = new.username) then
    raise exception 'No one on MeshPort is called %.arc', new.username using errcode = 'P0001';
  end if;
  return new;
end;
$$;

revoke all on function public.business_ledger_customer_check_username() from public, anon, authenticated;

drop trigger if exists business_ledger_customer_check_username on public.business_ledger_customers;
create trigger business_ledger_customer_check_username
  before insert or update of username on public.business_ledger_customers
  for each row execute function public.business_ledger_customer_check_username();
