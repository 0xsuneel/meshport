-- App names in the database (5 Dec 2026).
--
-- Many tables kept the names they had before the app's screens were named
-- (claims = Bring, merchant_* = Business, bulk_payments = Bulk pay, ub = Unified
-- Balance ...). Renaming live tables would break every function and edge
-- function that reads them, so nothing is renamed here. Instead:
--   1. every public table gets a note (COMMENT) saying what the app calls it,
--      shown in the Supabase table editor;
--   2. columns whose names differ from the app's words get a note too;
--   3. read-only views named like the app (brings, transfers,
--      business_payments ...) for checking data with the app's words.
--      They run with the caller's rights (security_invoker) and only the
--      service role / dashboard can read them: no new access for app users.
-- docs/NAMES.md in the repo holds the same map.
--
-- Notes are only added to tables that have none, so existing notes stay.

do $$
declare
  r record;
begin
  for r in
    select c.relname, t.note
    from (values

    -- Activity / Pay / Receive
    ('activity', 'App: Activity list (every row a user sees in Activity). activity_type: send=Sent (Pay), receive=Received, bridge=Multichain Transfer (Transfer), claim=Multichain Credit (Bring), swap=Swap, bulk=Bulk Payment, p2p_*=P2P. View: app_activity, transfers.'),
    ('transactions', 'App: older Pay / Receive history (Arc sends). New moves are in activity and transaction_intents.'),
    ('transaction_notes', 'App: the note typed on Pay / Request ("What is it for?").'),
    ('verified_transfers', 'App: moves the server checked on chain before giving rewards (kind multichain = Transfer/Bring).'),
    ('move_timings', 'App: how long each Transfer / Bring / Swap took, step by step (kind = transfer|bring|swap).'),
    -- Bring / Transfer (Multichain Hub)
    ('claims', 'App: Bring (Multichain Hub > Bring): USDC brought from another chain to Arc. Screen: MultichainClaimPage. Workers: claim-submit, claim-worker, claim-recovery-scan. View: brings.'),
    ('ub_claim_intents', 'App: Unified Balance Bring / business auto-convert: a signed Unified Balance spend the server finishes (Circle Gateway). View: unified_balance_moves.'),
    ('bridge_sessions', 'App: old Bring flow (deposit then claim). No longer written; kept for history.'),
    ('pending_bridges', 'App: old Transfer flow (burn then mint). No longer written; Transfers are in activity (activity_type=bridge). View: transfers.'),
    ('multichain_transactions', 'App: old Multichain Hub history. No longer written.'),
    ('settlements', 'App: Business > Cash out / Settle: one run that brings a business''s payments on other chains to Arc.'),
    ('settlement_legs', 'App: Business > Settlement details: one chain''s part of a Cash out / Settle.'),
    ('external_balance_snapshots', 'App: Multichain Hub balances on other chains (cache).'),
    -- Business
    ('merchant_applications', 'App: Business > Apply for a business account. View: business_applications.'),
    ('merchant_payment_intents', 'App: Business > Request payment / Invoice / Pay link payment (kind request|invoice). code = the code on the QR. View: business_payment_requests.'),
    ('merchant_payments', 'App: Business > Payments (money received by a business, any chain). View: business_payments.'),
    ('merchant_refunds', 'App: Business > Payments > Refund. View: business_refunds.'),
    ('merchant_fee_returns', 'App: Business refund: the MeshPort fee given back to the business after a refund.'),
    ('merchant_chain_receipts', 'App: Business payments received on other chains, waiting to be brought to Arc (Cash out). View: business_chain_payments.'),
    ('merchant_unmatched_deposits', 'App: Business > payments that arrived without a matching request code (to assign by hand).'),
    ('merchant_auto_convert', 'App: Business > Settings > Auto cash out (bring other-chain payments to Arc on a schedule).'),
    ('merchant_deposit_cursors', 'Server: how far the business payment watcher has read each chain.'),
    ('merchant_watch_lock', 'Server: lock so one business payment watcher runs at a time.'),
    ('business_payouts', 'App: Business > Pay staff (saved payouts, repeat schedule).'),
    ('business_salary_payments', 'App: Business > Staff > Salary paid.'),
    ('business_salary_reminded', 'Server: salary reminder already sent for that day.'),
    ('business_staff', 'App: Business > Staff.'),
    ('business_staff_days', 'App: Business > Staff > Attendance days (present/absent/overtime).'),
    ('business_attendance', 'App: Business > Staff > Check in / Check out.'),
    ('business_stores', 'App: Business > Stores (name, logo, tax, bill footer).'),
    ('business_counters', 'App: Business > Counters (tills in a store).'),
    ('business_items', 'App: Business > Items (price list for bills).'),
    ('business_pay_links', 'App: Business > Pay links.'),
    ('business_ledger_customers', 'App: Business > Customers (credit book).'),
    ('business_ledger_entries', 'App: Business > Customers > entries (gave / got).'),
    ('business_activity_log', 'App: Business > Activity (who in the team did what).'),
    ('business_direct_seen', 'Server: direct payments to a business wallet already looked at.'),
    -- Bulk pay
    ('bulk_payments', 'App: Bulk pay (pay many people at once; Business > Pay staff uses it too). View: bulk_pay.'),
    -- P2P
    ('p2p_offers', 'App: P2P > Ads (buy / sell offers).'),
    ('p2p_trades', 'App: P2P > Orders.'),
    ('p2p_trade_messages', 'App: P2P > Order chat.'),
    ('p2p_ratings', 'App: P2P > Feedback.'),
    ('p2p_payment_methods', 'App: P2P > Payment methods.'),
    ('p2p_banned_users', 'App: P2P users blocked by admin.'),
    ('p2p_fx_rates', 'App: P2P currency prices.'),
    ('p2p_fx_state', 'Server: P2P price update state.'),
    -- Chat / Split
    ('conversations', 'App: Chats (one row per chat).'),
    ('messages', 'App: Chats > messages (type payment_sent / payment_received = Chat pay).'),
    ('chat_blocks', 'App: Chats > Block.'),
    ('chat_mutes', 'App: Chats > Mute.'),
    ('chat_reports', 'App: Chats > Report.'),
    ('chat_senders', 'App: Chats > message requests (first message from someone new).'),
    ('contacts', 'App: Contacts / Favourites.'),
    ('splits', 'App: Split (split a bill).'),
    ('split_messages', 'App: Split > comments.'),
    -- Rewards
    ('user_points', 'App: Rewards > points balance.'),
    ('point_transactions', 'App: Rewards > points history.'),
    ('point_awards_log', 'Server: points already given per day.'),
    ('daily_tx_rewards', 'App: Rewards > daily moves count.'),
    ('reward_claims', 'App: Rewards > Claim Rewards (points to USDC).'),
    ('reward_offers', 'App: Rewards > Offers.'),
    ('user_offers', 'App: Rewards > Offers a user started.'),
    ('reward_usdc', 'App: Rewards > USDC won (scratch cards).'),
    ('scratch_cards', 'App: Rewards > Scratch cards.'),
    ('rewards', 'App: Rewards list (old).'),
    -- Account / wallet
    ('users', 'App: Account / Profile (account_type personal|business).'),
    ('wallet_events', 'App: wallet unlock / passcode / sign events (for checking wallet problems).'),
    ('wallet_login_nonces', 'Server: one-time codes for wallet sign-in.'),
    ('wallet_ownership_proofs', 'Server: proof that an account owns a wallet.'),
    ('push_subscriptions', 'App: Settings > Notifications (this device).'),
    ('notifications', 'App: bell / Notifications (P2P).'),
    ('support_tickets', 'App: Help > Support tickets.'),
    -- Home / admin / server
    ('app_ads', 'App: Home cards / ads.'),
    ('app_settings', 'Admin: feature switches (turn app features on/off).'),
    ('settings_logs', 'Admin: who changed a feature switch.'),
    ('news_items', 'App: Updates (news).'),
    ('fx_rate_history', 'App: currency prices over time.'),
    ('admin_users', 'Admin panel users.'),
    ('admin_audit_log', 'Admin panel: what each admin did.'),
    ('admin_broadcasts', 'Admin panel: notifications sent to everyone.'),
    ('admin_recovery_log', 'Admin panel: Recover actions on stuck moves.'),
    ('client_errors', 'App errors and "[perf ...]" timing lines sent from phones.'),
    ('payment_alert_log', 'Server: payment alerts already sent.'),
    ('alchemy_webhooks', 'Server: chain watch webhooks (Alchemy).'),
    ('relay_funding_log', 'Server: gas top-ups by MeshPort''s relayer.'),
    ('relayer_nonce', 'Server: next nonce of MeshPort''s relayer.'),
    ('rpc_usage', 'Server: chain RPC calls per minute.'),
    ('rate_limit_counters', 'Server: rate limits.'),
    ('job_locks', 'Server: background job locks.'),
    ('cron_gate_runs', 'Server: background job last run.'),
    ('cron_job_originals', 'Server: saved background job schedules.'),
    ('indexer_fast_lock', 'Server: chain indexer lock.')
    ) as t(name, note)
    join pg_class c on c.relname = t.name and c.relkind = 'r'
    join pg_namespace n on n.oid = c.relnamespace and n.nspname = 'public'
    where obj_description(c.oid, 'pg_class') is null
  loop
    execute format('comment on table public.%I is %L', r.relname, r.note);
  end loop;
end $$;

-- Columns whose names differ from the app's words. Only columns that exist
-- and have no note yet.
do $$
declare
  r record;
  note text;
begin
  for r in
    select c.table_name, c.column_name
    from information_schema.columns c
    where c.table_schema = 'public'
      and c.table_name in (select relname from pg_class k join pg_namespace n on n.oid = k.relnamespace
                           where n.nspname = 'public' and k.relkind = 'r')
  loop
    note := case
      when r.column_name in ('merchant_wallet')            then 'App: the business''s wallet.'
      when r.column_name in ('merchant_auth_uid')          then 'App: the business account (auth id).'
      when r.column_name in ('merchant_user_id')           then 'App: the business account (users.id).'
      when r.column_name in ('merchant_name')              then 'App: the business name shown to the payer.'
      when r.column_name in ('owner_auth_uid')             then 'App: the business owner (auth id).'
      when r.column_name in ('ub_intent_id')               then 'App: the Unified Balance move that brought this to Arc (ub_claim_intents.id).'
      when r.column_name in ('auto_convert')               then 'App: Business > Auto cash out.'
      when r.column_name in ('claim_id')                   then 'App: the Bring (claims.id).'
      when r.column_name in ('intent_id') and r.table_name like 'merchant_%' then 'App: the payment request / invoice (merchant_payment_intents.id).'
      when r.column_name in ('transaction_intent_id')      then 'The move the user asked for (transaction_intents.id).'
      when r.column_name in ('settlement_id')              then 'App: the Cash out / Settle run (settlements.id).'
      when r.column_name in ('meshport_fee')               then 'App: MeshPort fee shown on the screen.'
      when r.column_name in ('arrived_amount')             then 'App: amount that arrived (shown as "Received").'
      when r.column_name in ('source_chain')               then 'App: "From" chain.'
      when r.column_name in ('destination_chain','dest_chain') then 'App: "To" chain.'
      when r.table_name = 'activity' and r.column_name = 'activity_type' then 'App label: send=Sent, receive=Received, bridge=Multichain Transfer, claim=Multichain Credit (Bring), swap=Swap, bulk=Bulk Payment, p2p_sell_order=P2P Sell Order Created, p2p_refund=P2P Refund, p2p_purchase=P2P Amount Credited.'
      when r.table_name = 'transaction_intents' and r.column_name = 'feature' then 'App: pay=Pay (also Chat pay), swap=Swap, bulkpay=Bulk pay / Pay staff.'
      when r.table_name = 'merchant_payment_intents' and r.column_name = 'kind' then 'App: request=Request payment, invoice=Invoice.'
      when r.table_name = 'merchant_payment_intents' and r.column_name = 'code' then 'App: the payment code in the QR / link.'
      when r.table_name = 'claims' and r.column_name = 'status' then 'App Bring step: the screen shows Bridging / Verifying / Settling / Arrived from this.'
      when r.table_name = 'users' and r.column_name = 'store_name' then 'App: Business name.'
      when r.table_name = 'users' and r.column_name like 'biz_%' then 'App: Business > Settings.'
      else null
    end;
    if note is not null and col_description(format('public.%I', r.table_name)::regclass,
         (select attnum from pg_attribute where attrelid = format('public.%I', r.table_name)::regclass and attname = r.column_name)) is null then
      execute format('comment on column public.%I.%I is %L', r.table_name, r.column_name, note);
    end if;
  end loop;
end $$;

-- Read-only views named like the app. security_invoker: they read with the
-- caller's rights, so RLS on the tables still applies. Only the service role
-- (server, dashboard) may read them.

create or replace view public.brings with (security_invoker = true) as
  select id, created_at, wallet_address, source_chain as from_chain, amount, arrived_amount,
         meshport_fee, status, error, delay_reason, tx_hash as source_tx_hash,
         destination_tx_hash as arc_tx_hash, recovered_via, completed_at, settlement_id
  from public.claims;
comment on view public.brings is 'App: Bring. Read-only view of claims with the app''s words.';

create or replace view public.transfers with (security_invoker = true) as
  select id, created_at, wallet_address, source_chain as from_chain, destination_chain as to_chain,
         token_symbol, amount, arrived_amount, status, error, tx_hash, destination_tx_hash
  from public.activity where activity_type = 'bridge';
comment on view public.transfers is 'App: Transfer (Multichain Hub > Transfer). Read-only view of activity rows of type bridge.';

create or replace view public.app_activity with (security_invoker = true) as
  select id, created_at, wallet_address,
         case activity_type
           when 'send' then 'Sent' when 'receive' then 'Received' when 'swap' then 'Swap'
           when 'bridge' then 'Multichain Transfer' when 'claim' then 'Multichain Credit (Bring)'
           when 'deposit' then 'Bridge Deposit' when 'withdraw' then 'Withdraw'
           when 'bulk' then 'Bulk Payment' when 'p2p_sell_order' then 'P2P Sell Order Created'
           when 'p2p_refund' then 'P2P Refund' when 'p2p_purchase' then 'P2P Amount Credited'
           else activity_type end as app_label,
         activity_type, source_chain as from_chain, destination_chain as to_chain, token_symbol,
         amount, usd_value, counterparty_address, status, tx_hash, error
  from public.activity;
comment on view public.app_activity is 'App: Activity, with the label the Activity screen shows (app_label).';

create or replace view public.business_payment_requests with (security_invoker = true) as
  select id, created_at, code, case kind when 'request' then 'Request payment' when 'invoice' then 'Invoice' else kind end as app_kind,
         merchant_wallet as business_wallet, merchant_name as business_name, store_id, counter_id, link_id as pay_link_id,
         requested_amount, received_amount, currency, status, payment_method, source_chain as from_chain,
         customer_username, payer_name, order_number, paid_at, expires_at, due_date
  from public.merchant_payment_intents;
comment on view public.business_payment_requests is 'App: Business > Request payment / Invoice / Pay link payments. Read-only view of merchant_payment_intents.';

create or replace view public.business_payments with (security_invoker = true) as
  select id, created_at, intent_id as request_id, merchant_wallet as business_wallet, source_chain as from_chain,
         amount, fee as meshport_fee, method, status, customer_username, from_address as payer_wallet,
         tx_hash, arc_tx_hash, collected_at, order_number, late
  from public.merchant_payments;
comment on view public.business_payments is 'App: Business > Payments. Read-only view of merchant_payments.';

create or replace view public.business_refunds with (security_invoker = true) as
  select id, created_at, payment_id, intent_id as request_id, merchant_wallet as business_wallet,
         customer_wallet, amount, reason, refund_chain, route, tx_hash
  from public.merchant_refunds;
comment on view public.business_refunds is 'App: Business > Payments > Refund. Read-only view of merchant_refunds.';

create or replace view public.business_applications with (security_invoker = true) as
  select id, created_at, username, wallet_address, business_name, business_type, status, review_note, reviewed_at
  from public.merchant_applications;
comment on view public.business_applications is 'App: Apply for a business account. Read-only view of merchant_applications.';

create or replace view public.business_chain_payments with (security_invoker = true) as
  select id, created_at, merchant_wallet as business_wallet, source_chain as from_chain, amount, order_number,
         status, from_address as payer_wallet, tx_hash, ub_intent_id as unified_balance_move_id, arc_tx_hash,
         converted_at as cashed_out_at, settlement_id
  from public.merchant_chain_receipts;
comment on view public.business_chain_payments is 'App: Business payments received on other chains (before Cash out). Read-only view of merchant_chain_receipts.';

create or replace view public.bulk_pay with (security_invoker = true) as
  select id, created_at, wallet_address, batch_name, purpose, recipient_count, total_amount, token, status, tx_hash
  from public.bulk_payments;
comment on view public.bulk_pay is 'App: Bulk pay (and Business > Pay staff). Read-only view of bulk_payments.';

create or replace view public.unified_balance_moves with (security_invoker = true) as
  select id, created_at, wallet_address, source_chain as from_chain, source_chains as from_chains, amount, send_amount,
         status, last_error, merchant as for_business, auto_convert as auto_cash_out, mint_tx as arc_tx_hash, completed_at
  from public.ub_claim_intents;
comment on view public.unified_balance_moves is 'App: Unified Balance Bring / business Auto cash out. Read-only view of ub_claim_intents.';

do $$
declare v text;
begin
  foreach v in array array['brings','transfers','app_activity','business_payment_requests','business_payments',
                           'business_refunds','business_applications','business_chain_payments','bulk_pay','unified_balance_moves']
  loop
    execute format('revoke all on public.%I from public, anon, authenticated', v);
    execute format('grant select on public.%I to service_role', v);
  end loop;
end $$;
