# App names ↔ code, server and database names

Many parts of MeshPort kept the names they had before the app's screens were
named. Nothing live is renamed, because renaming tables or functions would
break running code. This page maps each one instead.

In the database (Supabase), every table also has a note saying what the app
calls it (Table editor → table → description), and so do the columns whose
names differ from the app's words. The read-only views in the last column use
the app's words. Only the server and the dashboard can read them; app users
can't.

| App shows | Screen / code (`src/`) | Server (`api/`, `supabase/functions/`) | Database table | Read-only view |
|---|---|---|---|---|
| **Pay** (and **Chat pay**) | `features/pay`, `features/paysend`, `lib/arcService` | `pay-intent`, `api/arc-rpc.js` (relay) | `transaction_intents` (feature `pay`), `transaction_attempts`, `activity` (type `send`), `messages` (type `payment_sent`) | `app_activity` |
| **Receive** / **Request** | `features/receive` | – | `activity` (type `receive`), `transaction_notes` | `app_activity` |
| **Swap** | `features/swap`, `lib/swapService` | `swap-intent`, `api/swap-proxy.js` | `transaction_intents` (feature `swap`), `activity` (type `swap`) | `app_activity` |
| **Transfer** (Multichain Hub) | `features/multichain/MultichainTransferPage` | `transfer-worker`, `api/bridge-relay.ts` | `activity` (type `bridge`; Activity says "Multichain Transfer"), `move_timings` (kind `transfer`). Old, not written: `pending_bridges`, `bridge_sessions`, `multichain_transactions` | `transfers` |
| **Bring** (Multichain Hub) | `features/multichain/MultichainClaimPage` | `claim-submit`, `claim-worker`, `claim-recovery-scan`, `cctp-recovery`, `api/bridge-relay.ts` (gasless) | `claims`, `activity` (type `claim`; Activity says "Multichain Credit"), `move_timings` (kind `bring`) | `brings` |
| **Unified Balance** ("UB" in code) | `lib/ub*` (ubClaim, ubChains, ubFundRecovery), Bring/Transfer "Unified Balance" route | `ub-claim-worker` | `ub_claim_intents` | `unified_balance_moves` |
| **Multichain Hub** | `features/multichain`, route `/multichain` | `multichain-reward` | `external_balance_snapshots`, `verified_transfers` (kind `multichain`) | – |
| **Business** ("merchant" in code) | `features/business`, `features/merchant`, `lib/merchant`, routes `/biz…` | `merchant-pay`, `merchant-refund`, `business-direct`, `deposit-scan-all` | `merchant_*`, `business_*` | below |
| Business › **Apply** | `features/merchant/MerchantApplyPage` | `admin-api` (review) | `merchant_applications` | `business_applications` |
| Business › **Request payment / Invoice / Pay link** | `features/business` | `merchant-pay` | `merchant_payment_intents` (kind `request` / `invoice`), `business_pay_links` | `business_payment_requests` |
| Business › **Payments** | `features/business` | `merchant-pay`, `deposit-scan-all` | `merchant_payments`, `merchant_unmatched_deposits` | `business_payments` |
| Business › **Refund** | `features/business` (`refundScope`) | `merchant-refund` | `merchant_refunds`, `merchant_fee_returns` | `business_refunds` |
| Business › payments on other chains | `features/business` | `deposit-scan-all`, `ub-claim-worker` | `merchant_chain_receipts` | `business_chain_payments` |
| Business › **Cash out / Settle** | `features/business` | `claim-worker` | `settlements`, `settlement_legs` | – |
| Business › **Auto cash out** | Business settings | `ub-claim-worker` | `merchant_auto_convert`, `ub_claim_intents.auto_convert` | `unified_balance_moves` |
| Business › **Staff / Attendance / Salary** | `features/business` | – | `business_staff`, `business_staff_days`, `business_attendance`, `business_salary_payments` | – |
| Business › **Stores / Counters / Items / Customers** | `features/business` | – | `business_stores`, `business_counters`, `business_items`, `business_ledger_customers`, `business_ledger_entries` | – |
| **Bulk pay** / Business › **Pay staff** | `features/bulkpayout`, `lib/batchPay` | `bulkpay-intent`, `blockchain-indexer` (bulkpay confirmation) | `bulk_payments`, `business_payouts`, `transaction_intents` (feature `bulkpay`), `activity` (type `bulk`) | `bulk_pay` |
| **P2P** | `features/p2p` | `p2p-release-reconcile` | `p2p_offers` (Ads), `p2p_trades` (Orders), `p2p_trade_messages`, `p2p_ratings`, `p2p_payment_methods` | – |
| **Chats** | `features/chat` | `api/chat.ts`, `chat-expiry` | `conversations`, `messages`, `chat_*`, `contacts` | – |
| **Split** | `features/split` | – | `splits`, `split_messages` | – |
| **Rewards** | `features/rewards` | `rewards-claim-sign`, `multichain-reward` | `user_points`, `point_transactions`, `reward_claims`, `reward_offers`, `user_offers`, `reward_usdc`, `scratch_cards` | – |
| **Activity** | `features/activity`, `lib/ActivityService` | `activity-consumer`, `api/activity.ts` | `activity` | `app_activity` (has the label the screen shows) |
| **Updates** (news) | `features/news` | `news-sync` | `news_items` | – |
| Wallet / passcode | `lib/walletConfirm`, `wallet-frame/` | `wallet-login`, `prove-wallet`, `bind-session` | `wallet_events`, `wallet_vault`, `wallet_ownership_proofs` | – |

## Activity labels

`activity.activity_type` → what the Activity screen shows (`lib/ActivityService.activityLabel`):

| Stored | Shown |
|---|---|
| `send` | Sent |
| `receive` | Received |
| `swap` | Swap |
| `bridge` | Multichain Transfer |
| `claim` | Multichain Credit (a Bring) |
| `bulk` | Bulk Payment |
| `p2p_sell_order` / `p2p_refund` / `p2p_purchase` | P2P Sell Order Created / P2P Refund / P2P Amount Credited |

## Server logs

Log lines start with the function's name, e.g. `[claim-worker]`. To find a
flow's logs, look up its function names in the table above: Bring is
`claim-*`, Business is `merchant-*`, Bulk pay / Pay staff is `bulkpay-*`.
Phone-side timings are in `client_errors` with a message starting `[perf …]`,
and in `move_timings` (kind `transfer` / `bring` / `swap`).

## Checking with the views

```sql
select * from brings order by created_at desc limit 20;            -- Bring
select * from transfers order by created_at desc limit 20;         -- Transfer
select app_label, count(*) from app_activity group by 1;           -- Activity
select * from business_payments where business_wallet = '0x…';     -- Business › Payments
```

The views were added in `supabase/migrations/20261205210000_app_names_comments_and_views.sql`.
