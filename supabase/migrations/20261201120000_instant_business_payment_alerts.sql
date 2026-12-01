-- Instant "Payment received" for money landing in a business wallet on
-- another network (1 Dec 2026).
--
-- Alchemy's Address Activity webhook (and blockchain-indexer) write a
-- chain_events row within seconds of a transfer. Payment alerts, though, come
-- from merchant-pay's watch loop (it verifies the transfer on-chain and writes
-- merchant_chain_receipts → card, voice, push), and that loop only ran every
-- 30 minutes while no payment request was open: four payments on 1 Dec were
-- known in 2-5 s and alerted 10 min later.
--
--   1. A chain_events row for a business / approved-merchant wallet on a
--      network other than Arc starts the watch loop now (pg_net, the same
--      call cron makes). At most one start per 20 s; the loop runs ~57 s and
--      takes its own lock, so extra starts are skipped by it anyway.
--   2. The cron gate treats such a transfer in the last 15 minutes as busy
--      (watch every minute), and the idle gap drops from 30 to 2 minutes -
--      the backup for networks without an instant feed.
--   3. payment_alert_log: when each card showed and how its voice played,
--      written by the app, so alert timing can be checked per payment.

-- ── 1. Start the watch loop on a business transfer ───────────────────────
create or replace function public.business_chain_event_kick()
returns trigger
language plpgsql security definer set search_path = public
as $$
declare
  w text := lower(coalesce(new.wallet_address, ''));
  last timestamptz;
begin
  if new.event_type <> 'transfer_detected' or new.chain_id = 'arc' or w = '' then return new; end if;
  if not exists (select 1 from users u where lower(u.wallet_address) = w and u.account_type = 'business')
     and not exists (select 1 from merchant_applications a where a.wallet_address = w and a.status = 'approved') then
    return new;
  end if;
  select r.last_run into last from cron_gate_runs r where r.jobname = 'merchant-deposit-kick';
  if last is not null and last > now() - interval '20 seconds' then return new; end if;
  insert into cron_gate_runs (jobname, last_run) values ('merchant-deposit-kick', now())
  on conflict (jobname) do update set last_run = excluded.last_run;
  perform net.http_post(
    url := 'https://cvvpzfvzweszuuxvaayb.supabase.co/functions/v1/merchant-pay',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'claim_worker_service_key')
    ),
    body := jsonb_build_object('action', 'watch'),
    timeout_milliseconds := 30000
  );
  return new;
exception when others then
  -- An alert must never block recording the transfer itself.
  raise warning 'business_chain_event_kick: %', sqlerrm;
  return new;
end
$$;
revoke all on function public.business_chain_event_kick() from public, anon, authenticated;

drop trigger if exists chain_events_business_kick on public.chain_events;
create trigger chain_events_business_kick after insert on public.chain_events
  for each row execute function public.business_chain_event_kick();

-- ── 2. Cron gate: busy after a business transfer; 2-minute idle backup ────
create or replace function public.cron_should_run(p_job text)
 returns boolean
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  tx_busy boolean;
  busy    boolean;
  last    timestamptz;
  idle    interval;
begin
  tx_busy := exists (
    select 1 from transaction_attempts
    where updated_at > now() - interval '2 hours'
       or (status::text in ('CREATED', 'BROADCASTING', 'SUBMITTED', 'CONFIRMING', 'SUBMITTED_UNKNOWN')
           and created_at > now() - interval '2 days'));

  busy := case p_job
    when 'ub-claim-worker-sweep' then exists (
      select 1 from ub_claim_intents where status::text in ('waiting', 'submitted'))
    when 'p2p-release-reconcile-sweep' then exists (
      select 1 from p2p_trades where status::text = 'released' and released_at is null)
    when 'transfer-worker-sweep' then exists (
      select 1 from activity where activity_type::text = 'bridge' and status::text = 'pending')
    when 'claim-worker-sweep' then exists (
      select 1 from claims where status::text not in ('completed', 'failed', 'cancelled', 'expired'))
    when 'pay-confirm-sweep' then exists (
      select 1 from transaction_attempts
      where status::text in ('SUBMITTED', 'CONFIRMING', 'SUBMITTED_UNKNOWN') and created_at > now() - interval '6 hours')
    when 'bulkpay-confirm-sweep' then exists (
      select 1 from transaction_attempts
      where status::text in ('SUBMITTED', 'CONFIRMING', 'SUBMITTED_UNKNOWN') and created_at > now() - interval '6 hours')
    when 'swap-confirm-sweep' then exists (
      select 1 from transaction_attempts
      where status::text in ('SUBMITTED', 'CONFIRMING', 'SUBMITTED_UNKNOWN') and created_at > now() - interval '6 hours')
    when 'activity-consumer-sweep' then exists (
      select 1 from chain_events
      where created_at > now() - interval '15 minutes' or confirmed_at > now() - interval '15 minutes')
    when 'ledger-interpret-sweep' then exists (
        select 1 from chain_events where confirmed_at > now() - interval '15 minutes')
      or exists (
        select 1 from transaction_attempts where updated_at > now() - interval '15 minutes')
    when 'merchant-deposit-watch' then exists (
      select 1 from merchant_payment_intents
      where status::text in ('pending', 'partially_paid')
        and created_at > now() - interval '2 days'
        and (expires_at is null or expires_at > now() - interval '1 day'))
      -- A business just received on another network: keep watching every minute.
      or exists (select 1 from cron_gate_runs r where r.jobname = 'merchant-deposit-kick' and r.last_run > now() - interval '15 minutes')
    when 'pay-nonce-recovery-sweep'      then tx_busy
    when 'swap-nonce-recovery-sweep'     then tx_busy
    when 'bulkpay-nonce-recovery-sweep'  then tx_busy
    when 'pay-reconcile-sweep'           then tx_busy
    when 'swap-reconcile-sweep'          then tx_busy
    when 'bulkpay-reconcile-sweep'       then tx_busy
    when 'swap-broadcast-recovery-sweep' then tx_busy
    when 'activity-ledger-link-sweep'    then tx_busy
    when 'chain-transfer-webhook-sweep' then exists (
      select 1 from activity
      where activity_type::text = 'receive' and status::text = 'completed'
        and metadata->>'receiveKind' = 'external_deposit'
        and metadata->>'pushed' is null
        and created_at > now() - interval '15 minutes')
    when 'name-register-sync' then exists (
      select 1 from users
      where name_onchain_status in ('pending', 'failed') and name_onchain_request is not null)
    when 'deposit-scan-all-reconcile' then false
    when 'blockchain-indexer-shadow'  then false
    else true
  end;

  if not busy then
    idle := case
      -- Business payments on other networks: the backup for networks without
      -- an instant feed (was 30 minutes).
      when p_job = 'merchant-deposit-watch' then interval '2 minutes'
      when p_job in ('chain-transfer-webhook-sweep', 'blockchain-indexer-shadow') then interval '30 minutes'
      else interval '6 hours' end;
    select r.last_run into last from cron_gate_runs r where r.jobname = p_job;
    if last is not null and last > now() - idle then
      return false;
    end if;
  end if;

  insert into cron_gate_runs (jobname, last_run) values (p_job, now())
  on conflict (jobname) do update set last_run = excluded.last_run;
  return true;
end
$function$;

-- ── 3. When each payment alert reached the merchant ──────────────────────
create table if not exists public.payment_alert_log (
  id            bigserial primary key,
  wallet_address text not null,
  source_chain  text not null,
  tx_hash       text not null,
  event         text not null check (event in ('card', 'voice', 'voice_speech', 'voice_blocked', 'voice_tap')),
  detected_at   timestamptz,
  at            timestamptz not null default now()
);
create index if not exists payment_alert_log_tx on public.payment_alert_log (lower(tx_hash));
create index if not exists payment_alert_log_wallet on public.payment_alert_log (wallet_address, at desc);
alter table public.payment_alert_log enable row level security;
revoke all on public.payment_alert_log from anon, authenticated;
grant all on public.payment_alert_log to service_role;
drop policy if exists payment_alert_log_service on public.payment_alert_log;
create policy payment_alert_log_service on public.payment_alert_log for all to service_role using (true) with check (true);

create or replace function public.log_payment_alert(p_wallet text, p_chain text, p_tx text, p_event text, p_detected_at timestamptz default null)
returns void
language plpgsql security definer set search_path = ''
as $$
begin
  if auth.uid() is null or not (lower(p_wallet) = any (public.my_business_wallets())
     or exists (select 1 from public.merchant_applications a where a.auth_uid = auth.uid() and a.status = 'approved' and lower(a.wallet_address) = lower(p_wallet))) then
    return; -- not this account's wallet: ignored, never an error for the app
  end if;
  if p_event not in ('card', 'voice', 'voice_speech', 'voice_blocked', 'voice_tap') then return; end if;
  insert into public.payment_alert_log (wallet_address, source_chain, tx_hash, event, detected_at)
  values (lower(p_wallet), left(p_chain, 64), left(p_tx, 128), p_event, p_detected_at);
end
$$;
revoke all on function public.log_payment_alert(text, text, text, text, timestamptz) from public, anon;
grant execute on function public.log_payment_alert(text, text, text, text, timestamptz) to authenticated;
