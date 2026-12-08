-- Settlement records: the 15-minute sweep says what it actually knows.
--
-- A leg left at 'planned' never started: its money is still on its network.
-- A leg left at 'sending' may have burned (phone closed mid-send): it is no
-- longer told "its balance is checked again next time" as if nothing left.
-- A leg 'sent' by its burn hash whose claim was filed but never attached
-- picks the claim up here (by hash), so the record follows it to Arc.
create or replace function public.settlement_close_stale(p_wallet text)
returns void
language plpgsql security definer set search_path = ''
as $$
declare r record;
begin
  for r in select id from public.settlements
            where wallet_address = lower(p_wallet) and status = 'running' and created_at < now() - interval '15 minutes'
  loop
    update public.settlement_legs set status = 'skipped', reason_code = 'not_started',
           reason = 'This network wasn''t started. Its money is still there and is checked again next time.', updated_at = now()
     where settlement_id = r.id and status = 'planned';
    update public.settlement_legs set status = 'skipped', reason_code = 'not_confirmed',
           reason = 'We couldn''t confirm this network was sent. If it left, it still arrives on Arc and shows in history. If not, it stays there for next time.', updated_at = now()
     where settlement_id = r.id and status = 'sending';
    -- claims_settlement_sync moves the leg along with its claim.
    update public.claims c set settlement_id = r.id
      from public.settlement_legs l
     where l.settlement_id = r.id and l.status = 'sent' and l.claim_id is null and l.burn_tx_hash is not null
       and lower(c.tx_hash) = lower(l.burn_tx_hash) and lower(c.wallet_address) = lower(p_wallet) and c.settlement_id is null;
    perform public.settlement_rollup(r.id);
  end loop;
end
$$;
revoke all on function public.settlement_close_stale(text) from public;
grant execute on function public.settlement_close_stale(text) to service_role;
revoke execute on function public.settlement_close_stale(text) from anon, authenticated;
