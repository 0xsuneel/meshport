-- Activity now shows "Transfer" (activity_type bridge) and "Bring" (claim)
-- instead of "Multichain Transfer" / "Multichain Credit" (5 Dec 2026).
-- Keep the app-named view and notes in step. Same columns, so the view keeps
-- its grants (service role only).

create or replace view public.app_activity with (security_invoker = true) as
  select id, created_at, wallet_address,
         case activity_type
           when 'send' then 'Sent' when 'receive' then 'Received' when 'swap' then 'Swap'
           when 'bridge' then 'Transfer' when 'claim' then 'Bring'
           when 'deposit' then 'Bridge Deposit' when 'withdraw' then 'Withdraw'
           when 'bulk' then 'Bulk Payment' when 'p2p_sell_order' then 'P2P Sell Order Created'
           when 'p2p_refund' then 'P2P Refund' when 'p2p_purchase' then 'P2P Amount Credited'
           else activity_type end as app_label,
         activity_type, source_chain as from_chain, destination_chain as to_chain, token_symbol,
         amount, usd_value, counterparty_address, status, tx_hash, error
  from public.activity;

comment on table public.activity is 'App: Activity list (every row a user sees in Activity). activity_type: send=Sent (Pay), receive=Received, bridge=Transfer, claim=Bring, swap=Swap, bulk=Bulk Payment, p2p_*=P2P. View: app_activity, transfers.';
comment on column public.activity.activity_type is 'App label: send=Sent, receive=Received, bridge=Transfer, claim=Bring, swap=Swap, bulk=Bulk Payment, p2p_sell_order=P2P Sell Order Created, p2p_refund=P2P Refund, p2p_purchase=P2P Amount Credited.';
