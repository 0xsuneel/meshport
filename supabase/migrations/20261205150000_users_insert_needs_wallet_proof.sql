-- New accounts need proof of the wallet (5 Dec 2026).
--
-- users_insert only required a session, so anyone could create an account
-- with someone else's wallet address (and, with it, the id derived from that
-- address). The unique wallet index then locked the real owner out. Now a
-- session may insert a users row only:
--   - for a wallet it proved it holds within the last hour (the prove-wallet
--     function checks a signature naming the session and records it here);
--   - with the id the app derives from that wallet (lib: AuthPages
--     deriveWalletUserId), or the session's own id.
-- Server code (service role) is unaffected. Existing rows are unaffected: all
-- 19 already have the derived id.
--
-- Safe to run more than once.

create table if not exists public.wallet_ownership_proofs (
  auth_uid  uuid        not null,
  wallet    text        not null,
  proved_at timestamptz not null default now(),
  primary key (auth_uid, wallet)
);
alter table public.wallet_ownership_proofs enable row level security;
revoke all on public.wallet_ownership_proofs from anon, authenticated;

create or replace function public.session_proved_wallet(p_wallet text)
returns boolean
language sql
stable
security definer
set search_path to ''
as $function$
  select auth.uid() is not null and exists (
    select 1 from public.wallet_ownership_proofs p
    where p.auth_uid = auth.uid()
      and p.wallet = lower(p_wallet)
      and p.proved_at > now() - interval '1 hour'
  )
$function$;
revoke execute on function public.session_proved_wallet(text) from public, anon;
grant execute on function public.session_proved_wallet(text) to authenticated, service_role;

-- The account id the app derives from a wallet address: SHA-256 of
-- 'meshport-wallet-user:' + the address without 0x, laid out as a v4 UUID.
create or replace function public.wallet_user_id(p_wallet text)
returns uuid
language sql
immutable
set search_path to ''
as $function$
  select (substr(x, 1, 8) || '-' || substr(x, 9, 4) || '-4' || substr(x, 14, 3) || '-'
          || to_hex((('x' || substr(x, 17, 1))::bit(4)::int & 3) | 8) || substr(x, 18, 3) || '-'
          || substr(x, 21, 12))::uuid
  from (select encode(sha256(convert_to('meshport-wallet-user:' || replace(lower(p_wallet), '0x', ''), 'UTF8')), 'hex') as x) h
$function$;

drop policy if exists users_insert on public.users;
create policy users_insert on public.users
  for insert with check (
    auth.uid() is not null
    and public.session_proved_wallet(wallet_address)
    and (id = public.wallet_user_id(wallet_address) or id = auth.uid())
  );

-- Proofs are only needed for an hour; clear old ones daily.
do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.unschedule(jobid) from cron.job where jobname = 'wallet-proof-cleanup';
    perform cron.schedule('wallet-proof-cleanup', '23 3 * * *',
      $job$delete from public.wallet_ownership_proofs where proved_at < now() - interval '1 day'$job$);
  end if;
end $$;
