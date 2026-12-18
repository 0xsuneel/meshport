-- One cron job a minute instead of ~25 (18 Dec 2026).
--
-- Why: pg_cron writes two Postgres log lines for every run of every job
-- ("cron job N starting: ..." and "... completed"), even when the job's gate
-- decides there is nothing to do. With ~25 jobs running every 1-15 minutes
-- that was ~32,000 log lines a day, about a fifth of the project's Log
-- Ingestion - the Free Plan quota it was about to go over. The setting that
-- turns those lines off (cron.log_statement) can only be changed by a server
-- restart setting, which the project can't set itself.
--
-- What changes: the frequent jobs below stay in cron.job with the same
-- command and schedule, but inactive. One job, cron-tick, runs every minute
-- and runs each of them whose schedule matches the current minute - the same
-- commands at the same minutes. Each runs in its own sub-transaction, so one
-- that fails is rolled back alone (a WARNING names it) and the others still
-- run. All of them take well under a second (checked in cron.job_run_details
-- before this change: longest 0.27 s).
--
-- Hourly and daily jobs are left as they are.
--
-- To change a ticked job: cron.alter_job its schedule or command as before
-- (keep it inactive; cron-tick reads them from cron.job). To take a job off
-- the tick: delete it from public.cron_tick_jobs and set it active again.
--
-- Undo everything:
--   select cron.unschedule('cron-tick');
--   select cron.alter_job(j.jobid, active := true)
--     from cron.job j join public.cron_tick_jobs t using (jobname);
--   drop table public.cron_tick_jobs;

create table if not exists public.cron_tick_jobs (
  jobname text primary key
);
alter table public.cron_tick_jobs enable row level security;
revoke all on table public.cron_tick_jobs from public, anon, authenticated;

-- True when the minute field of a 5-field cron schedule matches p_minute and
-- the other four fields are all '*'. Supports '*', 'n', 'a-b', '*/s',
-- 'a-b/s', 'n/s' and comma lists - every form the ticked jobs use. Anything
-- else returns false (such a job would simply not run from the tick, which
-- is why only the jobs listed below are moved).
create or replace function public.cron_minute_matches(p_schedule text, p_minute int)
returns boolean
language plpgsql
immutable
set search_path = public
as $$
declare
  f text[] := regexp_split_to_array(trim(p_schedule), '\s+');
  part text;
  range_part text;
  step int;
  lo int;
  hi int;
begin
  if array_length(f, 1) <> 5 or f[2] <> '*' or f[3] <> '*' or f[4] <> '*' or f[5] <> '*' then
    return false;
  end if;
  foreach part in array string_to_array(f[1], ',') loop
    step := 1;
    range_part := part;
    if position('/' in part) > 0 then
      range_part := split_part(part, '/', 1);
      step := split_part(part, '/', 2)::int;
    end if;
    if range_part = '*' then
      lo := 0; hi := 59;
    elsif position('-' in range_part) > 0 then
      lo := split_part(range_part, '-', 1)::int;
      hi := split_part(range_part, '-', 2)::int;
    else
      lo := range_part::int;
      hi := case when position('/' in part) > 0 then 59 else lo end;
    end if;
    if step > 0 and p_minute between lo and hi and (p_minute - lo) % step = 0 then
      return true;
    end if;
  end loop;
  return false;
end
$$;
revoke all on function public.cron_minute_matches(text, int) from public, anon, authenticated;

create or replace function public.cron_tick()
returns void
language plpgsql
set search_path = public
as $$
declare
  m int := extract(minute from now())::int;
  j record;
begin
  for j in
    select c.jobid, c.jobname, c.command, c.schedule
      from cron.job c
      join public.cron_tick_jobs t on t.jobname = c.jobname
     where not c.active
     order by c.jobid
  loop
    if public.cron_minute_matches(j.schedule, m) then
      begin
        execute regexp_replace(trim(j.command), ';\s*$', '');
      exception when others then
        raise warning 'cron-tick: job % (%) failed: % (%)', j.jobid, j.jobname, sqlerrm, sqlstate;
      end;
    end if;
  end loop;
end
$$;
revoke all on function public.cron_tick() from public, anon, authenticated;

insert into public.cron_tick_jobs (jobname) values
  -- every minute
  ('p2p-release-reconcile-sweep'), ('p2p-expiry-reminders'), ('ub-claim-worker-sweep'),
  ('merchant-deposit-watch'), ('chain-transfer-webhook-sweep'), ('business-direct-watch'),
  -- every 2 minutes
  ('claim-worker-sweep'), ('pay-confirm-sweep'), ('transfer-worker-sweep'), ('fee-return-send'),
  ('activity-consumer-sweep'), ('bulkpay-confirm-sweep'), ('swap-confirm-sweep'),
  -- every 3, 5, 10, 15 and 30 minutes
  ('ledger-interpret-sweep'), ('merchant-expire-orders'),
  ('deposit-scan-all-reconcile'), ('blockchain-indexer-shadow'), ('bulkpay-nonce-recovery-sweep'),
  ('pay-nonce-recovery-sweep'), ('name-register-sync'), ('swap-nonce-recovery-sweep'),
  ('bulkpay-reconcile-sweep'), ('pay-reconcile-sweep'), ('swap-reconcile-sweep'),
  ('swap-broadcast-recovery-sweep'), ('activity-ledger-link-sweep'), ('p2p-fx-refresh'),
  ('attempt-reaper-sweep'), ('indexer-fast'), ('indexer-fast-rest')
on conflict (jobname) do nothing;

-- Only jobs whose schedule the tick can read move over; any other listed
-- name is dropped from the list (and keeps running on its own).
delete from public.cron_tick_jobs t
 where not exists (
   select 1 from cron.job c
    where c.jobname = t.jobname
      and exists (select 1 from generate_series(0, 59) g where public.cron_minute_matches(c.schedule, g)));

do $mig$
declare j record;
begin
  for j in select c.jobid from cron.job c join public.cron_tick_jobs t using (jobname) where c.active loop
    perform cron.alter_job(j.jobid, active := false);
  end loop;
  if not exists (select 1 from cron.job where jobname = 'cron-tick') then
    perform cron.schedule('cron-tick', '* * * * *', 'select public.cron_tick()');
  end if;
end
$mig$;
