-- Business › Payment settings: "Receive straight on Arc" (15 Dec 2026).
-- On (the default): customers paying from another network may send it
-- straight into the business's Arc balance through Circle. Off: the pay page
-- offers only a payment on the customer's own network.
alter table public.users add column if not exists shop_direct_arc boolean not null default true;

-- Anyone (the pay page): is it on for this business, by username or wallet?
create or replace function public.shop_direct_arc(p_username text default null, p_wallet text default null)
returns boolean
language sql
stable
security definer
set search_path to ''
as $$
  select coalesce((
    select x.shop_direct_arc from public.users x
     where x.account_type = 'business'
       and ((p_username is not null and lower(x.username) = lower(regexp_replace(trim(p_username), '\.arc$', '')))
         or (p_wallet is not null and lower(x.wallet_address) = lower(trim(p_wallet))))
     limit 1
  ), true)
$$;

-- The owner turns it on or off.
create or replace function public.set_shop_direct_arc(p_on boolean)
returns void
language plpgsql
security definer
set search_path to ''
as $$
begin
  if p_on is null then raise exception 'Choose on or off'; end if;
  update public.users set shop_direct_arc = p_on
   where auth_uid = auth.uid() and account_type = 'business';
end $$;

revoke execute on function public.shop_direct_arc(text, text) from public;
grant execute on function public.shop_direct_arc(text, text) to anon, authenticated;
revoke execute on function public.set_shop_direct_arc(boolean) from public, anon;
grant execute on function public.set_shop_direct_arc(boolean) to authenticated;
