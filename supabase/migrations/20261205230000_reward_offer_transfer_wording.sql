-- Rewards say "Transfer" like the Multichain Hub (5 Dec 2026). Wording only;
-- the offer counts the same thing (Transfers out of Arc, checked on chain).
update public.reward_offers set title = 'Make 2 transfers'
where id = 'multi2_week' and title = 'Make 2 multichain transfers';
