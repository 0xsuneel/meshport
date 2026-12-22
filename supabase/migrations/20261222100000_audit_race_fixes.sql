-- Audit fixes (22 Dec 2026): reward limits, claims and payment hashes under
-- concurrent calls. Functions, one index and permissions; no row changes.
--
-- Apply BEFORE deploying the rewards-claim-sign function: it calls
-- reserve_reward_claim (4).

-- 1. Indexer clean-up functions: servers only. Already so in production; this
--    makes a fresh database match.
revoke execute on function public.prune_chain_events(integer) from public, anon, authenticated;
revoke execute on function public.prune_shadow_reports(integer) from public, anon, authenticated;
grant execute on function public.prune_chain_events(integer) to service_role;
grant execute on function public.prune_shadow_reports(integer) to service_role;

-- 2. Scratch cards and offers: same rules as 20261206035817, now under one
--    lock. One lock (not one per person) because the $25 a day budget is
--    shared by everyone, and a single lock can't deadlock with itself.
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
  -- One grant at a time: the limits are sums, so two at once would both see room.
  perform pg_advisory_xact_lock(hashtext('reward-grants'));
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
  -- One grant at a time: the limits are sums, so two at once would both see room.
  perform pg_advisory_xact_lock(hashtext('reward-grants'));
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

create or replace function public.reward_offer_step(p_user text, p_usd numeric, p_kind text)
returns void
language plpgsql security definer set search_path to '' as $$
declare
  o record;
  day date := (now() at time zone 'utc')::date;
  card uuid;
begin
  -- One grant at a time: the limits are sums, so two at once would both see room.
  perform pg_advisory_xact_lock(hashtext('reward-grants'));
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

-- 3. A payment's hash is set once. Before, its owner could put a finished
--    payment back to SUBMITTED with any other hash.
create or replace function public.mark_attempt_submitted(p_attempt_id uuid, p_tx_hash text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  me     text;
  owner  text;
  saved  text;
  hash   text := lower(coalesce(p_tx_hash, ''));
begin
  if p_attempt_id is null then
    return jsonb_build_object('success', false, 'error', 'attemptId required');
  end if;
  if hash !~ '^0x[0-9a-f]{64}$' then
    return jsonb_build_object('success', false, 'error', 'a valid txHash is required');
  end if;
  if auth.uid() is null then
    return jsonb_build_object('success', false, 'error', 'not_linked');
  end if;
  select lower(u.wallet_address) into me from users u where u.auth_uid = auth.uid() limit 1;
  if me is null or me = '' then
    return jsonb_build_object('success', false, 'error', 'not_linked');
  end if;
  select lower(a.wallet_address), lower(a.tx_hash) into owner, saved
    from transaction_attempts a where a.id = p_attempt_id for update;
  if owner is null or owner <> me then
    return jsonb_build_object('success', false, 'error', 'Not your transaction');
  end if;
  if saved = hash then
    return jsonb_build_object('success', true); -- said twice: nothing to do
  end if;
  if saved is not null then
    return jsonb_build_object('success', false, 'error', 'This payment already has a transaction');
  end if;
  update transaction_attempts
     set tx_hash = hash, status = 'SUBMITTED', submitted_at = now()
   where id = p_attempt_id;
  return jsonb_build_object('success', true);
end
$$;
revoke all on function public.mark_attempt_submitted(uuid, text) from public, anon;
grant execute on function public.mark_attempt_submitted(uuid, text) to authenticated;

-- 4. Reserving a claim in one step: the daily limit, taking the balance and
--    the reservation record all happen, or none does. rewards-claim-sign did
--    these as separate calls: two at once could pass the limit together, and a
--    failed record could lose the balance it had just taken.
create unique index if not exists point_transactions_claim_uq on public.point_transactions (tx_hash)
  where reason in ('claim_reserved', 'claim_reserved_usdc');

create or replace function public.reserve_reward_claim(
  p_user text, p_wallet text, p_points integer, p_claim_id text, p_source text, p_daily_limit integer)
returns jsonb
language plpgsql security definer set search_path to '' as $$
declare
  day_start timestamptz := date_trunc('day', now() at time zone 'utc') at time zone 'utc';
  r record;
  used bigint;
  need bigint;
  have bigint;
begin
  if p_points is null or p_points < 1 or p_claim_id !~ '^0x[0-9a-f]{64}$' or p_source not in ('points', 'usdc') then
    raise exception 'invalid claim' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtext('reward-claim:' || p_user));

  -- The same claim again (a retry): already reserved, take nothing more.
  select t.user_id, t.points into r from public.point_transactions t
    where t.tx_hash = p_claim_id and t.reason in ('claim_reserved', 'claim_reserved_usdc');
  if found then
    if r.user_id <> p_user or -r.points <> p_points then return jsonb_build_object('error', 'other_claim'); end if;
    return jsonb_build_object('ok', true);
  end if;

  select coalesce(sum(abs(t.points)), 0) into used from public.point_transactions t
    where t.user_id = p_user and t.reason in ('claim_reserved', 'claim_reserved_usdc') and t.created_at >= day_start;
  if used + p_points > p_daily_limit then
    return jsonb_build_object('error', 'daily_limit', 'left', greatest(0, p_daily_limit - used));
  end if;

  if p_source = 'usdc' then
    need := p_points::bigint * 500; -- 1 point = 500 micro-USDC on the contract
    update public.reward_usdc set balance_micro = balance_micro - need, updated_at = now()
      where user_id = p_user and balance_micro >= need;
    if not found then
      select balance_micro into have from public.reward_usdc where user_id = p_user;
      return jsonb_build_object('error', 'balance', 'have', coalesce(have, 0), 'need', need);
    end if;
  else
    update public.user_points set total_points = total_points - p_points, updated_at = now()
      where user_id = p_user and total_points >= p_points;
    if not found then
      select total_points into have from public.user_points where user_id = p_user;
      return jsonb_build_object('error', 'balance', 'have', coalesce(have, 0), 'need', p_points);
    end if;
  end if;

  insert into public.point_transactions (user_id, wallet_address, points, reason, tx_hash)
    values (p_user, p_wallet, -p_points, case when p_source = 'usdc' then 'claim_reserved_usdc' else 'claim_reserved' end, p_claim_id);
  return jsonb_build_object('ok', true);
end;
$$;
revoke all on function public.reserve_reward_claim(text, text, integer, text, text, integer) from public, anon, authenticated;
grant execute on function public.reserve_reward_claim(text, text, integer, text, text, integer) to service_role;
