-- Fix of 20261205210000's notes (5 Dec 2026): in the Business app, "Settle"
-- (Settlements, Auto-settle) brings payments on other chains to Arc, and
-- "Cash out" is a different thing: selling USDC to your bank. The notes and
-- two view columns called settling "cash out". Wording only.

comment on table public.settlements is 'App: Business > Settle / Settlements: one run that brings a business''s payments on other chains to Arc. (Not Cash out, which is to the bank.)';
comment on table public.settlement_legs is 'App: Business > Settlement details: one chain''s part of a Settle.';
comment on table public.merchant_chain_receipts is 'App: Business payments received on other chains, waiting to be settled to Arc (Settle). View: business_chain_payments.';
comment on table public.merchant_auto_convert is 'App: Business > Auto-settle (settle other-chain payments to Arc on a schedule).';

do $$
declare r record;
begin
  for r in select table_name from information_schema.columns
           where table_schema = 'public' and column_name = 'auto_convert'
             and table_name in (select relname from pg_class where relkind = 'r')
  loop
    execute format('comment on column public.%I.auto_convert is %L', r.table_name, 'App: Business > Auto-settle.');
  end loop;
  for r in select table_name from information_schema.columns
           where table_schema = 'public' and column_name = 'settlement_id'
             and table_name in (select relname from pg_class where relkind = 'r')
  loop
    execute format('comment on column public.%I.settlement_id is %L', r.table_name, 'App: the Settle run (settlements.id).');
  end loop;
end $$;

-- Two view columns renamed, so the views are made again (nothing depends on them).
drop view public.business_chain_payments;
create view public.business_chain_payments with (security_invoker = true) as
  select id, created_at, merchant_wallet as business_wallet, source_chain as from_chain, amount, order_number,
         status, from_address as payer_wallet, tx_hash, ub_intent_id as unified_balance_move_id, arc_tx_hash,
         converted_at as settled_at, settlement_id
  from public.merchant_chain_receipts;
comment on view public.business_chain_payments is 'App: Business payments received on other chains (before Settle). Read-only view of merchant_chain_receipts.';

drop view public.unified_balance_moves;
create view public.unified_balance_moves with (security_invoker = true) as
  select id, created_at, wallet_address, source_chain as from_chain, source_chains as from_chains, amount, send_amount,
         status, last_error, merchant as for_business, auto_convert as auto_settle, mint_tx as arc_tx_hash, completed_at
  from public.ub_claim_intents;
comment on view public.unified_balance_moves is 'App: Unified Balance Bring / business Auto-settle. Read-only view of ub_claim_intents.';

revoke all on public.business_chain_payments, public.unified_balance_moves from public, anon, authenticated;
grant select on public.business_chain_payments, public.unified_balance_moves to service_role;
