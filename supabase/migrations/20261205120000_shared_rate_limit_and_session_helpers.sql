-- Remaining review items (5 Dec 2026).
--
-- 1. Shared rate limits: the relayers (api/bridge-relay, api/solana-fee-payer)
--    counted requests in each serverless instance's memory, so N warm
--    instances allowed N times the limit. rate_limit_hit() counts in one
--    fixed-window table every instance shares (api/_lib/sharedRateLimit).
-- 2. chain_events was readable by every session. Each wallet's events are
--    now visible only to a session that may use that wallet (the app reads
--    them through a Realtime subscription filtered to the user's own wallet;
--    the server uses the service role).
-- 3. session_may_use_wallet / session_may_use_user treated an account with
--    no linked login (auth_uid is null) as usable by any session. Every
--    account is linked (users_client_guard sets auth_uid on insert;
--    bind-session / wallet-login only re-link), so that branch only ever
--    opened accounts to strangers. Removed.
--
-- Safe to run more than once.

-- ── 1. Shared rate limits ───────────────────────────────────────────────────

create table if not exists public.rate_limit_counters (
  key          text        not null,
  window_start timestamptz not null,
  hits         integer     not null,
  primary key (key, window_start)
);
alter table public.rate_limit_counters enable row level security;
revoke all on public.rate_limit_counters from anon, authenticated;

-- Counts p_n hits against p_key in the current p_window_seconds window.
-- True when they fit under p_max (and records them), false otherwise (and
-- records nothing).
create or replace function public.rate_limit_hit(p_key text, p_max integer, p_window_seconds integer, p_n integer default 1)
returns boolean
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_window timestamptz;
  v_hits integer;
begin
  if p_key is null or length(p_key) = 0 or length(p_key) > 200
     or p_max is null or p_max < 1
     or p_window_seconds is null or p_window_seconds < 1 or p_window_seconds > 604800
     or p_n is null or p_n < 1 or p_n > p_max then
    return false;
  end if;
  v_window := to_timestamp(floor(extract(epoch from now()) / p_window_seconds) * p_window_seconds);
  insert into public.rate_limit_counters as c (key, window_start, hits)
  values (p_key, v_window, p_n)
  on conflict (key, window_start) do update
    set hits = c.hits + excluded.hits
    where c.hits + excluded.hits <= p_max
  returning c.hits into v_hits;
  return v_hits is not null;
end $function$;

revoke execute on function public.rate_limit_hit(text, integer, integer, integer) from public, anon, authenticated;
grant execute on function public.rate_limit_hit(text, integer, integer, integer) to service_role;

-- Old windows are no use after a day (the longest window); clear them hourly.
do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.unschedule(jobid) from cron.job where jobname = 'rate-limit-cleanup';
    perform cron.schedule('rate-limit-cleanup', '17 * * * *',
      $job$delete from public.rate_limit_counters where window_start < now() - interval '2 days'$job$);
  end if;
end $$;

-- ── 2. chain_events: only your own wallet's ─────────────────────────────────

drop policy if exists chain_events_select on public.chain_events;
drop policy if exists chain_events_select_own on public.chain_events;
create policy chain_events_select_own on public.chain_events
  for select using (public.session_may_use_wallet(wallet_address));

-- ── 3. Unlinked accounts are no one's ───────────────────────────────────────

create or replace function public.session_may_use_wallet(p_wallet text)
returns boolean
language sql
stable
security definer
set search_path to ''
as $function$
  select exists (
    select 1 from public.users u
    where u.auth_uid = auth.uid()
      and lower(u.wallet_address) = lower(p_wallet)
  )
$function$;

create or replace function public.session_may_use_user(p_user_id text)
returns boolean
language sql
stable
security definer
set search_path to ''
as $function$
  select case
    when p_user_id ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
      exists (select 1 from public.users u where u.id = p_user_id::uuid and u.auth_uid = auth.uid())
    else false
  end
$function$;
