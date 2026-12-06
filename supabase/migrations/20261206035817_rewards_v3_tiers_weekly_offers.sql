-- Rewards v3 (6 Dec 2026)
--   • A card's prize grows with the payment: five levels (under $1, $1-9.99,
--     $10-99.99, $100-199.99, $200+), each with its own odds of better luck /
--     points / USDC and its own ranges. Draws lean low: the top of a range
--     is rare (value = min + span × r²).
--   • $100+ levels only for payments to someone else, at most 2 such cards a
--     day; a swap (own money, either way) counts at most as $10-99.99.
--   • Limits: 10 cards, 50 points, $1 USDC a day per person (as before); new
--     $3 USDC per person over 7 days, and a $25 USDC a day budget across
--     everyone. Past a USDC limit a card gives points (or better luck).
--   • Offers: one activation per offer per 7 days (from activation). Flat
--     offers pay a known prize (USDC or points, never better luck); random
--     offers draw from a range with a 10% better-luck chance.
--   • New offer: Make 2 swaps → 30 points (flat).
--   Odds, ranges and limits live in reward_settings so they can be tuned
--   without a release.

-- ── Settings ──────────────────────────────────────────────────────────────
create table if not exists public.reward_settings (
  key        text primary key,
  value      jsonb not null,
  updated_at timestamptz not null default now()
);
alter table public.reward_settings enable row level security;
-- No policies: only the server (and these functions) read it.

insert into public.reward_settings (key, value) values
  ('tiers', '[
     {"min_usd": 0,   "lose": 20, "usdc_pct": 0,  "pts": [1, 5],   "cents": [0, 0]},
     {"min_usd": 1,   "lose": 20, "usdc_pct": 20, "pts": [5, 15],  "cents": [1, 5]},
     {"min_usd": 10,  "lose": 15, "usdc_pct": 30, "pts": [10, 25], "cents": [5, 20]},
     {"min_usd": 100, "lose": 10, "usdc_pct": 40, "pts": [20, 50], "cents": [10, 50]},
     {"min_usd": 200, "lose": 10, "usdc_pct": 45, "pts": [25, 50], "cents": [20, 100]}
   ]'::jsonb),
  ('limits', '{
     "daily_cards": 10, "daily_points": 50, "daily_usdc_micro": 1000000,
     "weekly_usdc_micro": 3000000, "global_daily_usdc_micro": 25000000,
     "big_min_usd": 100, "big_cards_per_day": 2, "capped_usd": 99.99
   }'::jsonb)
on conflict (key) do nothing;

-- A draw that leans low: min..max, the top rare.
create or replace function public.reward_draw(p_min integer, p_max integer)
returns integer language sql volatile set search_path to '' as $$
  select least(p_max, p_min + floor((p_max - p_min + 1) * power(random(), 2))::integer)
$$;
revoke all on function public.reward_draw(integer, integer) from public, anon, authenticated;

-- USDC this person may still get now: today's, this week's and everyone's
-- budget, whichever is least.
create or replace function public.reward_usdc_room(p_user text)
returns bigint
language plpgsql stable security definer set search_path to '' as $$
declare
  lim jsonb := coalesce((select value from public.reward_settings where key = 'limits'), '{}');
  day_start timestamptz := date_trunc('day', now() at time zone 'utc') at time zone 'utc';
  mine_today bigint; mine_week bigint; all_today bigint;
begin
  select coalesce(sum(usdc_micro), 0) into mine_today from public.scratch_cards where user_id = p_user and created_at >= day_start;
  select coalesce(sum(usdc_micro), 0) into mine_week from public.scratch_cards where user_id = p_user and created_at >= now() - interval '7 days';
  select coalesce(sum(usdc_micro), 0) into all_today from public.scratch_cards where created_at >= day_start;
  return greatest(0, least(
    coalesce((lim->>'daily_usdc_micro')::bigint, 1000000) - mine_today,
    coalesce((lim->>'weekly_usdc_micro')::bigint, 3000000) - mine_week,
    coalesce((lim->>'global_daily_usdc_micro')::bigint, 25000000) - all_today));
end;
$$;
revoke all on function public.reward_usdc_room(text) from public, anon, authenticated;

-- ── One card from a payment / swap / transfer ─────────────────────────────
-- Same signature as before (callers unchanged). p_source: 'payment',
-- 'swap', 'multichain'; 'offer' is kept for old callers (random range).
create or replace function public.reward_grant_card(p_user text, p_usd numeric, p_source text, p_ref uuid,
  p_usdc_min_cents integer default 5, p_usdc_max_cents integer default null)
returns uuid
language plpgsql security definer set search_path to '' as $$
declare
  lim jsonb := coalesce((select value from public.reward_settings where key = 'limits'), '{}');
  tiers jsonb := (select value from public.reward_settings where key = 'tiers');
  day_start timestamptz := date_trunc('day', now() at time zone 'utc') at time zone 'utc';
  today record;
  usd numeric := coalesce(p_usd, 0);
  big_min numeric := coalesce((lim->>'big_min_usd')::numeric, 100);
  t jsonb;
  pts_left integer;
  room bigint;
  roll double precision := random() * 100;
  kind text;
  micro bigint := 0;
  pts integer := 0;
  card uuid;
begin
  select * into today from public.reward_today(p_user);
  if p_source <> 'offer' and today.cards >= coalesce((lim->>'daily_cards')::integer, 10) then return null; end if;
  pts_left := greatest(0, coalesce((lim->>'daily_points')::integer, 50) - today.points);
  room := public.reward_usdc_room(p_user);

  if p_source = 'offer' then
    kind := 'usdc';
    micro := public.reward_draw(coalesce(p_usdc_min_cents, 10), coalesce(p_usdc_max_cents, 20))::bigint * 10000;
  else
    -- Swaps are your own money moving: never the big levels. Big levels at
    -- most N times a day; past that, the level below.
    if p_source = 'swap' then usd := least(usd, coalesce((lim->>'capped_usd')::numeric, 99.99)); end if;
    if usd >= big_min and (select count(*) from public.scratch_cards c
        where c.user_id = p_user and c.created_at >= day_start and c.source <> 'offer' and c.pay_amount >= big_min)
        >= coalesce((lim->>'big_cards_per_day')::integer, 2) then
      usd := least(usd, coalesce((lim->>'capped_usd')::numeric, 99.99));
    end if;
    select x into t from jsonb_array_elements(tiers) x
      where (x->>'min_usd')::numeric <= usd order by (x->>'min_usd')::numeric desc limit 1;
    if t is null then return null; end if;
    if roll < (t->>'lose')::numeric then
      kind := 'none';
    elsif roll < (t->>'lose')::numeric + (t->>'usdc_pct')::numeric then
      kind := 'usdc';
      micro := public.reward_draw((t->'cents'->>0)::integer, (t->'cents'->>1)::integer)::bigint * 10000;
    else
      kind := 'points';
    end if;
  end if;

  -- USDC trimmed to the room left (under 1 cent: points instead); points
  -- trimmed to today's left (none: better luck).
  if kind = 'usdc' then
    micro := least(micro, room);
    if micro < 10000 then kind := 'points'; micro := 0; end if;
  end if;
  if kind = 'points' then
    if t is null then t := (select x from jsonb_array_elements(tiers) x order by (x->>'min_usd')::numeric limit 1 offset 1); end if;
    pts := least(public.reward_draw((t->'pts'->>0)::integer, (t->'pts'->>1)::integer), pts_left);
    if pts < 1 then kind := 'none'; pts := 0; end if;
  end if;

  insert into public.scratch_cards (user_id, attempt_id, pay_amount, kind, points, usdc_micro, source)
    values (p_user, p_ref, coalesce(p_usd, 0), kind, coalesce(pts, 0), coalesce(micro, 0), p_source)
    on conflict (attempt_id) do nothing
    returning id into card;
  return card;
end;
$$;
revoke all on function public.reward_grant_card(text, numeric, text, uuid, integer, integer) from public, anon, authenticated;

-- Confirmed Pay / Bulk pay / Swap → a card (swaps as 'swap').
create or replace function public.grant_scratch_card()
returns trigger
language plpgsql security definer set search_path to '' as $$
declare
  it record;
  uid text;
  usd numeric;
begin
  select i.id, i.user_id, i.wallet_address, i.recipient_address, i.amount_atomic, coalesce(i.decimals, 6) as decimals, i.feature
    into it from public.transaction_intents i where i.id = new.intent_id;
  if it.id is null or it.feature not in ('pay', 'bulkpay', 'swap') then return new; end if;
  if it.feature <> 'swap' and it.recipient_address is not null
     and lower(it.recipient_address) = lower(coalesce(new.wallet_address, it.wallet_address)) then return new; end if;
  uid := public.reward_person(it.user_id, coalesce(new.wallet_address, it.wallet_address));
  if uid is null then return new; end if;
  usd := coalesce(it.amount_atomic, 0) / power(10::numeric, it.decimals);
  if usd <= 0 then return new; end if;
  perform public.reward_grant_card(uid, usd, case when it.feature = 'swap' then 'swap' else 'payment' end, new.id);
  return new;
exception when others then
  raise warning 'grant_scratch_card: %', sqlerrm;
  return new;
end;
$$;

-- ── Offers: flat or random, swaps ─────────────────────────────────────────
alter table public.reward_offers add column if not exists prize_type text not null default 'random';
alter table public.reward_offers add column if not exists flat_usdc_cents integer;
alter table public.reward_offers add column if not exists flat_points integer;
alter table public.reward_offers add column if not exists lose_pct integer not null default 0;
alter table public.reward_offers drop constraint if exists reward_offers_prize_type_check;
alter table public.reward_offers add constraint reward_offers_prize_type_check check (
  (prize_type = 'random')
  or (prize_type = 'flat' and ((flat_usdc_cents between 1 and 100) or (flat_points between 1 and 500))));
alter table public.reward_offers drop constraint if exists reward_offers_lose_pct_check;
alter table public.reward_offers add constraint reward_offers_lose_pct_check check (lose_pct between 0 and 50);
alter table public.reward_offers drop constraint if exists reward_offers_kind_check;
alter table public.reward_offers add constraint reward_offers_kind_check check (kind in ('pay', 'merchant', 'multichain', 'swap'));

update public.reward_offers set prize_type = 'random', usdc_min_cents = 5,  usdc_max_cents = 20, lose_pct = 10 where id = 'pay3_week';
update public.reward_offers set prize_type = 'flat',   flat_usdc_cents = 30, lose_pct = 0 where id = 'pay5_big';
update public.reward_offers set prize_type = 'flat',   flat_usdc_cents = 25, lose_pct = 0 where id = 'shop3_week';
update public.reward_offers set prize_type = 'random', usdc_min_cents = 10, usdc_max_cents = 25, lose_pct = 10 where id = 'multi2_week';
insert into public.reward_offers (id, title, line, steps, min_usd, window_days, usdc_min_cents, usdc_max_cents, sort, kind, prize_type, flat_points, lose_pct)
values ('swap2_week', 'Make 2 swaps', 'of $1 or more on 2 different days within 7 days', 2, 1, 7, 1, 1, 5, 'swap', 'flat', 30, 0)
on conflict (id) do nothing;

-- The prize card for a finished offer.
create or replace function public.reward_grant_offer_card(p_user text, p_offer text)
returns uuid
language plpgsql security definer set search_path to '' as $$
declare
  r record;
  room bigint;
  kind text;
  micro bigint := 0;
  pts integer := 0;
  card uuid;
begin
  select * into r from public.reward_offers where id = p_offer;
  if r.id is null then return null; end if;
  room := public.reward_usdc_room(p_user);
  if r.prize_type = 'flat' and r.flat_points is not null and r.flat_usdc_cents is null then
    kind := 'points'; pts := r.flat_points;
  elsif r.prize_type = 'random' and random() * 100 < r.lose_pct then
    kind := 'none';
  else
    kind := 'usdc';
    micro := (case when r.prize_type = 'flat' then r.flat_usdc_cents
                   else public.reward_draw(r.usdc_min_cents, r.usdc_max_cents) end)::bigint * 10000;
    -- Over a USDC limit (rare): what fits, else points worth trying for.
    micro := least(micro, room);
    if micro < 10000 then
      micro := 0;
      pts := least(25, greatest(0, 50 - (select t.points from public.reward_today(p_user) t)));
      kind := case when pts > 0 then 'points' else 'none' end;
    end if;
  end if;
  insert into public.scratch_cards (user_id, attempt_id, pay_amount, kind, points, usdc_micro, source)
    values (p_user, gen_random_uuid(), 0, kind, pts, micro, 'offer')
    returning id into card;
  return card;
end;
$$;
revoke all on function public.reward_grant_offer_card(text, text) from public, anon, authenticated;

create or replace function public.reward_offer_step(p_user text, p_usd numeric, p_kind text)
returns void
language plpgsql security definer set search_path to '' as $$
declare
  o record;
  day date := (now() at time zone 'utc')::date;
  card uuid;
begin
  for o in
    select uo.id, uo.progress, r.steps, r.id as offer_id
    from public.user_offers uo join public.reward_offers r on r.id = uo.offer_id
    where uo.user_id = p_user and uo.completed_at is null and uo.expires_at > now()
      and r.kind = p_kind and p_usd >= r.min_usd
      and uo.last_step_day is distinct from day
    for update of uo
  loop
    if o.progress + 1 >= o.steps then
      card := public.reward_grant_offer_card(p_user, o.offer_id);
      update public.user_offers set progress = o.steps, last_step_day = day, completed_at = now(), card_id = card where id = o.id;
    else
      update public.user_offers set progress = o.progress + 1, last_step_day = day where id = o.id;
    end if;
  end loop;
end;
$$;
revoke all on function public.reward_offer_step(text, numeric, text) from public, anon, authenticated;

-- Confirmed Pay → pay offers; confirmed Swap → swap offers.
create or replace function public.advance_offers()
returns trigger
language plpgsql security definer set search_path to '' as $$
declare
  it record;
  uid text;
  usd numeric;
begin
  select i.id, i.user_id, i.wallet_address, i.recipient_address, i.amount_atomic, coalesce(i.decimals, 6) as decimals, i.feature
    into it from public.transaction_intents i where i.id = new.intent_id;
  if it.id is null or it.feature not in ('pay', 'swap') then return new; end if;
  if it.feature = 'pay' and it.recipient_address is not null
     and lower(it.recipient_address) = lower(coalesce(new.wallet_address, it.wallet_address)) then return new; end if;
  uid := public.reward_person(it.user_id, coalesce(new.wallet_address, it.wallet_address));
  if uid is null then return new; end if;
  usd := coalesce(it.amount_atomic, 0) / power(10::numeric, it.decimals);
  if usd <= 0 then return new; end if;
  perform public.reward_offer_step(uid, usd, it.feature);
  return new;
exception when others then
  raise warning 'advance_offers: %', sqlerrm;
  return new;
end;
$$;

-- ── Activating: once per offer per 7 days ─────────────────────────────────
create or replace function public.activate_offer(p_offer text)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $$
declare
  me text := public.reward_me();
  r record;
  cur record;
  last record;
  biz boolean;
begin
  if me is null then raise exception 'not signed in'; end if;
  select coalesce(u.account_type, 'personal') = 'business' into biz from public.users u where u.id::text = me;
  if biz then raise exception 'offers are for personal accounts'; end if;
  select * into r from public.reward_offers where id = p_offer and active;
  if r.id is null then raise exception 'offer not found'; end if;
  -- One at a time per person and offer.
  perform pg_advisory_xact_lock(hashtext('offer:' || me || ':' || r.id));
  select * into cur from public.user_offers where user_id = me and offer_id = r.id and completed_at is null for update;
  if cur.id is not null then
    if cur.expires_at > now() then
      return jsonb_build_object('activated_at', cur.activated_at, 'expires_at', cur.expires_at, 'progress', cur.progress, 'already', true);
    end if;
    -- Ran out unfinished: close it (progress kept for the record).
    update public.user_offers set completed_at = cur.expires_at where id = cur.id;
  end if;
  select * into last from public.user_offers where user_id = me and offer_id = r.id order by activated_at desc limit 1;
  if last.id is not null and last.activated_at > now() - interval '7 days' then
    raise exception 'offer available again at %', to_char((last.activated_at + interval '7 days') at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')
      using errcode = 'P0001';
  end if;
  insert into public.user_offers (user_id, offer_id, expires_at)
    values (me, r.id, now() + make_interval(days => r.window_days))
    returning * into cur;
  return jsonb_build_object('activated_at', cur.activated_at, 'expires_at', cur.expires_at, 'progress', 0, 'already', false);
end;
$$;
revoke all on function public.activate_offer(text) from public, anon;
grant execute on function public.activate_offer(text) to authenticated;

-- my_offers: the prize and when it can be activated again.
drop function if exists public.my_offers();
create or replace function public.my_offers()
returns table (
  id text, kind text, title text, line text, steps integer, min_usd numeric, window_days integer,
  activated_at timestamptz, expires_at timestamptz, progress integer, completed_at timestamptz, last_step_day date,
  prize_type text, flat_usdc_cents integer, flat_points integer, usdc_min_cents integer, usdc_max_cents integer, lose_pct integer,
  next_available_at timestamptz
)
language sql stable security definer set search_path to '' as $$
  select r.id, r.kind, r.title, r.line, r.steps, r.min_usd, r.window_days,
         uo.activated_at, uo.expires_at, uo.progress, uo.completed_at, uo.last_step_day,
         r.prize_type, r.flat_usdc_cents, r.flat_points, r.usdc_min_cents, r.usdc_max_cents, r.lose_pct,
         uo.activated_at + interval '7 days'
  from public.reward_offers r
  left join lateral (
    select x.activated_at, x.expires_at, x.progress, x.completed_at, x.last_step_day
    from public.user_offers x
    where x.user_id = public.reward_me() and x.offer_id = r.id
    order by x.activated_at desc limit 1
  ) uo on true
  where r.active
  order by r.sort, r.id
$$;
revoke all on function public.my_offers() from public, anon;
grant execute on function public.my_offers() to authenticated;
