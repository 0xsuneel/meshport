-- Payment charges (28 Nov, like Paytm's "Payment Charges"): MeshPort's fee
-- on each business payment, shown to the business - and given back when it
-- refunds the payment ("Payment Charges Reversed on Void/Reversal").
--
-- merchant_payments.fee: what MeshPortCheckout kept (its Paid event), read
-- by business-direct. null = not read yet; 0 = no fee (a plain transfer,
-- another network).

alter table public.merchant_payments add column if not exists fee numeric;

-- Charges given back on a refund: the refunded share of the payment's fee,
-- sent from MeshPort's fee wallet to the business by the relay
-- (api/bridge-relay, action fee_return) - queued here by the refund itself.
create table if not exists public.merchant_fee_returns (
  id uuid primary key default gen_random_uuid(),
  refund_id uuid not null unique references public.merchant_refunds(id) on delete cascade,
  payment_id uuid not null,
  merchant_wallet text not null,
  amount numeric,
  status text not null default 'pending' check (status in ('pending', 'sending', 'sent', 'failed', 'none')),
  tx_hash text,
  error text,
  attempts int not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.merchant_fee_returns enable row level security;
-- The business reads its own (to show "Payment charges returned").
drop policy if exists mfr_select_own on public.merchant_fee_returns;
create policy mfr_select_own on public.merchant_fee_returns for select to authenticated
  using (merchant_wallet in (select lower(u.wallet_address) from public.users u where u.auth_uid = auth.uid()));

create or replace function public.merchant_refunds_queue_fee_return()
returns trigger language plpgsql security definer set search_path to '' as $function$
begin
  if new.payment_id is not null then
    insert into public.merchant_fee_returns (refund_id, payment_id, merchant_wallet)
    values (new.id, new.payment_id, lower(new.merchant_wallet))
    on conflict (refund_id) do nothing;
  end if;
  return new;
end $function$;
drop trigger if exists merchant_refunds_fee_return on public.merchant_refunds;
create trigger merchant_refunds_fee_return after insert on public.merchant_refunds
  for each row execute function public.merchant_refunds_queue_fee_return();

-- The relay takes the next returns to send (atomically - two runs never send
-- one twice): the refunded share of the fee, never more than the fee in total.
-- A payment whose fee isn't read yet waits; one with no fee is closed ('none').
create or replace function public.fee_returns_claim(p_limit int default 10)
returns table (id uuid, merchant_wallet text, amount numeric)
language plpgsql security definer set search_path to '' as $function$
declare r record; v_fee numeric; v_amt numeric; v_paid numeric; v_given numeric; v_share numeric;
begin
  for r in select f.id, f.payment_id, f.merchant_wallet, f.refund_id from public.merchant_fee_returns f
            where f.status = 'pending' or (f.status = 'failed' and f.attempts < 5 and f.updated_at < now() - interval '5 minutes')
            order by f.created_at limit greatest(1, least(p_limit, 25)) for update skip locked
  loop
    select p.fee, p.amount into v_fee, v_paid from public.merchant_payments p where p.id = r.payment_id;
    if v_fee is null then continue; end if;
    if v_fee <= 0 or v_paid is null or v_paid <= 0 then
      update public.merchant_fee_returns set status = 'none', amount = 0, updated_at = now() where merchant_fee_returns.id = r.id;
      continue;
    end if;
    select x.amount into v_amt from public.merchant_refunds x where x.id = r.refund_id;
    select coalesce(sum(f2.amount), 0) into v_given from public.merchant_fee_returns f2
     where f2.payment_id = r.payment_id and f2.id <> r.id and f2.status in ('sent', 'sending');
    v_share := least(round(v_fee * least(v_amt, v_paid) / v_paid, 6), greatest(v_fee - v_given, 0));
    if v_share < 0.000001 then
      update public.merchant_fee_returns set status = 'none', amount = 0, updated_at = now() where merchant_fee_returns.id = r.id;
      continue;
    end if;
    update public.merchant_fee_returns set status = 'sending', amount = v_share, attempts = attempts + 1, updated_at = now()
     where merchant_fee_returns.id = r.id;
    id := r.id; merchant_wallet := r.merchant_wallet; amount := v_share;
    return next;
  end loop;
end $function$;
revoke execute on function public.fee_returns_claim(int) from anon, authenticated, public;

-- The relay reports back: sent (with its transaction) or failed (retried later).
create or replace function public.fee_return_done(p_id uuid, p_tx text, p_error text default null)
returns void language plpgsql security definer set search_path to '' as $function$
declare f public.merchant_fee_returns;
begin
  update public.merchant_fee_returns set status = case when p_tx is not null then 'sent' else 'failed' end,
         tx_hash = coalesce(p_tx, tx_hash), error = p_error, updated_at = now()
   where id = p_id and status = 'sending' returning * into f;
  if f.id is not null and f.status = 'sent' then
    perform public.merchant_notify(f.merchant_wallet, 'merchant_fee_returned', 'Payment charges returned',
      '$' || trim(to_char(f.amount, 'FM999999990.000000')) || ' USDC back to you for a refunded payment');
  end if;
end $function$;
revoke execute on function public.fee_return_done(uuid, text, text) from anon, authenticated, public;

-- business-direct fills in fees: payments not read yet (other networks have
-- none - set at once), and what it found. The business's own Activity shows
-- what actually arrived (price minus fee).
create or replace function public.payments_fee_pending(p_limit int default 40)
returns table (id uuid, tx_hash text, merchant_wallet text)
language plpgsql security definer set search_path to '' as $function$
begin
  update public.merchant_payments set fee = 0 where fee is null and source_chain <> 'Arc_Testnet';
  return query select p.id, p.tx_hash, p.merchant_wallet from public.merchant_payments p
    where p.fee is null and p.source_chain = 'Arc_Testnet' order by p.created_at desc limit greatest(1, least(p_limit, 500));
end $function$;
revoke execute on function public.payments_fee_pending(int) from anon, authenticated, public;

create or replace function public.merchant_payment_set_fee(p_id uuid, p_fee numeric)
returns void language plpgsql security definer set search_path to '' as $function$
declare p public.merchant_payments;
begin
  update public.merchant_payments set fee = greatest(round(coalesce(p_fee, 0), 6), 0) where id = p_id and fee is null returning * into p;
  if p.id is null then return; end if;
  update public.activity a set amount = p.amount - p.fee
   where a.activity_type = 'receive' and lower(a.wallet_address) = p.merchant_wallet
     and lower(a.tx_hash) = 'recv_' || lower(p.tx_hash) and a.amount is distinct from p.amount - p.fee;
end $function$;
revoke execute on function public.merchant_payment_set_fee(uuid, numeric) from anon, authenticated, public;

-- Every 2 minutes while a charge refund waits: the relay sends it (internal secret).
select cron.schedule('fee-return-send', '*/2 * * * *', $cron$
do $gate$ begin
  if exists (select 1 from public.merchant_fee_returns f where f.status = 'pending'
              or (f.status = 'failed' and f.attempts < 5)) then
    perform net.http_post(
      url := 'https://meshport.xyz/api/bridge-relay',
      headers := jsonb_build_object('Content-Type', 'application/json',
        'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'p2p_push_secret')),
      body := jsonb_build_object('action', 'fee_return'), timeout_milliseconds := 60000);
  end if;
end $gate$;
$cron$);
