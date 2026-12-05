-- Close payments whose transaction number was given away (5 Dec 2026).
--
-- pay-intent / swap-intent / bulkpay-intent reserve a nonce for every
-- payment and mark it SUBMITTED straight away. If that payment is never sent
-- (passcode closed, signing failed), the next payment from the wallet finds
-- the same nonce free on Arc and takes it back (reclaimStaleAttempt: the
-- attempt becomes DROPPED / RECLAIMED_STALE_NONCE, no tx_hash). Nothing then
-- closed the payment itself: the attempt reaper only looks at attempts still
-- CREATED, so these stayed "SUBMITTED" forever (live: 84 pay + 12 swap).
--
-- Checked live: every one was never sent. No released attempt ever got a
-- hash, and the sends that look like them are the person's retries, each
-- recorded on its own payment.
--
-- Now, like the reaper does for attempts it drops: the payment is FAILED,
-- with failure_code NONCE_RELEASED, as soon as its only attempt is released
-- without a hash. If a hash does arrive for it later (a send that was only
-- slow), it goes back to SUBMITTED so the normal confirmation picks it up.
--
-- Safe to run more than once.

create or replace function public.transaction_attempts_close_released_intent()
returns trigger
language plpgsql
security definer
set search_path to ''
as $function$
begin
  if new.failure_code = 'RECLAIMED_STALE_NONCE' and new.tx_hash is null
     and old.failure_code is distinct from new.failure_code then
    update public.transaction_intents i
       set status = 'FAILED',
           completed_at = now(),
           failure_code = 'NONCE_RELEASED',
           failure_message = 'Never sent: its transaction number was released for a later payment.'
     where i.id = new.intent_id
       and i.status in ('AUTHORIZING', 'SUBMITTED')
       and i.feature in ('pay', 'swap', 'bulkpay')
       and not exists (select 1 from public.transaction_attempts a where a.intent_id = i.id and a.tx_hash is not null);
  elsif old.tx_hash is null and new.tx_hash is not null then
    update public.transaction_intents i
       set status = 'SUBMITTED', completed_at = null, failure_code = null, failure_message = null
     where i.id = new.intent_id
       and i.status = 'FAILED'
       and i.failure_code = 'NONCE_RELEASED';
  end if;
  return null;
end $function$;

revoke execute on function public.transaction_attempts_close_released_intent() from public, anon, authenticated;

drop trigger if exists transaction_attempts_close_released_intent on public.transaction_attempts;
create trigger transaction_attempts_close_released_intent
  after update of failure_code, tx_hash on public.transaction_attempts
  for each row execute function public.transaction_attempts_close_released_intent();

-- The ones already stuck.
update public.transaction_intents i
   set status = 'FAILED',
       completed_at = coalesce(i.completed_at, now()),
       failure_code = 'NONCE_RELEASED',
       failure_message = 'Never sent: its transaction number was released for a later payment.'
 where i.status in ('AUTHORIZING', 'SUBMITTED')
   and i.feature in ('pay', 'swap', 'bulkpay')
   and exists (select 1 from public.transaction_attempts a
                where a.intent_id = i.id and a.failure_code = 'RECLAIMED_STALE_NONCE' and a.tx_hash is null)
   and not exists (select 1 from public.transaction_attempts a where a.intent_id = i.id and a.tx_hash is not null);
