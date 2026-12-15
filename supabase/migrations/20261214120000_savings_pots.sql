-- Savings pots (Save page, "My savings"): money a person sets aside inside
-- their own wallet. Nothing moves on-chain - a pot is a labelled amount the
-- app keeps out of "Available to spend". Each row belongs to one account
-- (public.users.id), so pots follow the person to a new device; access goes
-- through my_user_ids() like chat_mutes.
create table if not exists public.savings_pots (
  id          uuid primary key default gen_random_uuid(),
  owner_id    uuid not null default public.my_user_id() references public.users(id) on delete cascade,
  name        text not null check (char_length(btrim(name)) between 1 and 40),
  emoji       text not null default '💰' check (char_length(emoji) <= 16),
  goal        numeric(20, 6) check (goal is null or goal > 0),
  target_date date,
  amount      numeric(20, 6) not null default 0 check (amount >= 0),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

create index if not exists savings_pots_owner_idx on public.savings_pots (owner_id, created_at);

alter table public.savings_pots enable row level security;

drop policy if exists savings_pots_select on public.savings_pots;
drop policy if exists savings_pots_insert on public.savings_pots;
drop policy if exists savings_pots_update on public.savings_pots;
drop policy if exists savings_pots_delete on public.savings_pots;
create policy savings_pots_select on public.savings_pots for select using (owner_id = any ((select public.my_user_ids())::uuid[]));
create policy savings_pots_insert on public.savings_pots for insert with check (owner_id = any ((select public.my_user_ids())::uuid[]) and amount = 0);
create policy savings_pots_update on public.savings_pots for update using (owner_id = any ((select public.my_user_ids())::uuid[])) with check (owner_id = any ((select public.my_user_ids())::uuid[]));
create policy savings_pots_delete on public.savings_pots for delete using (owner_id = any ((select public.my_user_ids())::uuid[]));

grant select, insert, update, delete on public.savings_pots to anon, authenticated;

-- Up to 20 pots per account.
create or replace function public.savings_pots_cap() returns trigger
language plpgsql security definer set search_path to '' as $$
begin
  if (select count(*) from public.savings_pots p where p.owner_id = new.owner_id) >= 20 then
    raise exception 'You can have up to 20 pots';
  end if;
  return new;
end $$;
drop trigger if exists savings_pots_cap on public.savings_pots;
create trigger savings_pots_cap before insert on public.savings_pots for each row execute function public.savings_pots_cap();

create or replace function public.savings_pots_touch() returns trigger
language plpgsql set search_path to '' as $$
begin new.updated_at := now(); return new; end $$;
drop trigger if exists savings_pots_touch on public.savings_pots;
create trigger savings_pots_touch before update on public.savings_pots for each row execute function public.savings_pots_touch();

-- Add to / take from a pot in one step, so two quick taps can't lose an
-- update. p_delta > 0 adds, < 0 moves money back; a pot never goes below 0.
-- Runs as the caller, so the row rules above still apply.
create or replace function public.savings_pot_move(p_pot uuid, p_delta numeric)
returns numeric language plpgsql security invoker set search_path to '' as $$
declare v numeric;
begin
  if p_delta is null or p_delta = 0 or abs(p_delta) > 1000000000 then raise exception 'Invalid amount'; end if;
  update public.savings_pots set amount = amount + p_delta
   where id = p_pot and amount + p_delta >= 0
  returning amount into v;
  if v is null then raise exception 'Not enough in this pot'; end if;
  return v;
end $$;
revoke execute on function public.savings_pot_move(uuid, numeric) from public;
grant execute on function public.savings_pot_move(uuid, numeric) to anon, authenticated;

-- Trigger-only helpers: not callable through the API.
revoke execute on function public.savings_pots_cap() from public, anon, authenticated;
revoke execute on function public.savings_pots_touch() from public, anon, authenticated;
