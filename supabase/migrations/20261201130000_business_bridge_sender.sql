-- Who sent a bridged payment, for the instant "Payment received" card (1 Dec 2026).
--
-- USDC bridged to a business on another network arrives as a CCTP mint (from
-- the zero address), so the first signal can't name the payer. The payer's
-- own MeshPort transfer row (activity, type bridge) names the business as
-- its recipient: matched by this mint's hash, or - while that row is still
-- open, the usual case 1-3 s after the mint - by network, recipient and
-- amount in the last 30 minutes (merchant-pay's payment check matches the
-- same way, ~15 s later). Only the business itself may ask, and only about
-- money sent to it.
create or replace function public.business_bridge_sender(p_wallet text, p_chain text, p_tx text, p_amount numeric)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  w text := lower(p_wallet);
  tx text := lower(p_tx);
  chains text[] := array[p_chain, case when p_chain = 'Polygon_Sepolia' then 'Polygon_Amoy_Testnet' else p_chain end];
  r record;
begin
  if not public.may_settle_wallet(w) then return null; end if;
  select a.wallet_address, u.username, u.display_name into r
    from public.activity a
    left join public.users u on lower(u.wallet_address) = lower(a.wallet_address)
   where a.activity_type = 'bridge'
     and lower(a.wallet_address) <> w
     and (lower(a.destination_tx_hash) = tx
          or (a.destination_chain = any (chains)
              and lower(a.counterparty_address) = w
              and (a.destination_tx_hash is null or lower(a.destination_tx_hash) = tx)
              and a.amount >= p_amount and a.amount <= p_amount + 1
              and a.created_at > now() - interval '30 minutes'))
   order by (lower(a.destination_tx_hash) = tx) desc nulls last, a.created_at desc
   limit 1;
  if not found then return null; end if;
  return jsonb_build_object('wallet', lower(r.wallet_address), 'username', r.username, 'name', r.display_name);
end
$$;
revoke all on function public.business_bridge_sender(text, text, text, numeric) from public, anon;
grant execute on function public.business_bridge_sender(text, text, text, numeric) to authenticated;
