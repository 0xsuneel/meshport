-- Savings pots were removed from the app (15 Dec 2026): Save is Earn only.
drop function if exists public.savings_pot_move(uuid, numeric);
drop table if exists public.savings_pots;
drop function if exists public.savings_pots_cap();
drop function if exists public.savings_pots_touch();
