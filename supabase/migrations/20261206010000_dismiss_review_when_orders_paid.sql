-- A "needs review" deposit (one payment that fits several open orders) has
-- nothing left to decide once every one of those orders is paid by other
-- payments: assigning it would only overpay one. 12 Nov 2026: four such
-- cards sat open for weeks after both their orders were paid. Dismiss them
-- when the last candidate order is paid; the payment itself stays in the
-- merchant's balance and Activity as an ordinary receive.
create or replace function public.merchant_dismiss_settled_reviews()
returns trigger
language plpgsql
security definer
set search_path to ''
as $$
begin
  update public.merchant_unmatched_deposits d
     set status = 'dismissed', updated_at = now()
   where d.status = 'needs_review'
     and d.reason = 'multiple_orders'
     and new.code = any(d.candidate_codes)
     and not exists (
       select 1 from unnest(d.candidate_codes) c(code)
         join public.merchant_payment_intents i on i.code = c.code
        where i.status <> 'paid');
  return null;
end $$;

revoke execute on function public.merchant_dismiss_settled_reviews() from public, anon, authenticated;

drop trigger if exists merchant_dismiss_settled_reviews on public.merchant_payment_intents;
create trigger merchant_dismiss_settled_reviews
  after update of status on public.merchant_payment_intents
  for each row when (new.status = 'paid' and old.status is distinct from 'paid')
  execute function public.merchant_dismiss_settled_reviews();
