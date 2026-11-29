-- Chat between customers and businesses.
--
-- 1. A business may message a personal account only once that person has
--    dealt with it: paid it, messaged it, been sent a bill or payment
--    request by it, or saved it in their contacts. Customers message any
--    business; businesses message each other freely. Checked by the
--    messages insert rule and by the chat server (api/chat), which writes
--    with the service key.
--    Chat text is device-only (deleted once the recipient's phone saves it),
--    so "has messaged" is kept in chat_senders: who has ever sent whom a
--    message - no content, no times beyond the first.
-- 2. Mute: chat_mutes (owner mutes muted). Their messages still arrive but
--    send no notification; payments, receipts and bills still notify.
-- 3. Report: chat_reports, filed with chat_report() (can also block).
--    Admins list them (admin_chat_reports, with how many different people
--    reported the same account in 30 days - 3 or more flags it) and mark
--    them handled. Nothing changes on the reported account by itself.

begin;

-- ── 1. Who has messaged whom ────────────────────────────────────────────
create table if not exists public.chat_senders (
  sender_id    uuid not null references public.users(id) on delete cascade,
  recipient_id uuid not null references public.users(id) on delete cascade,
  first_at     timestamptz not null default now(),
  primary key (sender_id, recipient_id)
);
alter table public.chat_senders enable row level security;
-- Server-side only (no policies, no grants to app roles).
revoke all on public.chat_senders from anon, authenticated;

create or replace function public.chat_senders_record()
returns trigger language plpgsql security definer set search_path = '' as $$
declare other uuid;
begin
  if new.type not in ('text', 'payment_sent') then return new; end if;
  select case when c.participant_a = new.sender_id then c.participant_b else c.participant_a end
    into other from public.conversations c where c.id = new.conversation_id;
  if other is not null and other <> new.sender_id then
    insert into public.chat_senders (sender_id, recipient_id) values (new.sender_id, other)
      on conflict do nothing;
  end if;
  return new;
end $$;
revoke all on function public.chat_senders_record() from public, anon, authenticated;
drop trigger if exists chat_senders_record on public.messages;
create trigger chat_senders_record after insert on public.messages
  for each row execute function public.chat_senders_record();

-- What's still known from before: messages kept on the server (payment
-- cards, undelivered text) and each chat's last sender.
insert into public.chat_senders (sender_id, recipient_id, first_at)
select m.sender_id,
       case when c.participant_a = m.sender_id then c.participant_b else c.participant_a end,
       min(m.created_at)
  from public.messages m join public.conversations c on c.id = m.conversation_id
 where m.type in ('text', 'payment_sent') and c.participant_a <> c.participant_b
   and m.sender_id in (c.participant_a, c.participant_b)
 group by 1, 2
on conflict do nothing;
insert into public.chat_senders (sender_id, recipient_id, first_at)
select c.last_message_sender,
       case when c.participant_a = c.last_message_sender then c.participant_b else c.participant_a end,
       coalesce(c.last_message_at, c.created_at)
  from public.conversations c
 where c.last_message_sender is not null and c.participant_a <> c.participant_b
   and c.last_message_sender in (c.participant_a, c.participant_b)
on conflict do nothing;

-- May `sender` message `recipient`? Only a business messaging a personal
-- account is limited.
create or replace function public.chat_business_may_message(sender uuid, recipient uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  with b as (select id, account_type, lower(coalesce(wallet_address, '')) w from public.users where id = sender),
       c as (select id, account_type, lower(coalesce(wallet_address, '')) w from public.users where id = recipient)
  select sender = recipient
      or coalesce((select account_type from b), '') <> 'business'
      or coalesce((select account_type from c), 'personal') = 'business'
      -- saved the business in their contacts
      or exists (select 1 from public.contacts k where k.owner_id = recipient and k.contact_id = sender)
      -- messaged or paid the business in chat
      or exists (select 1 from public.chat_senders s where s.sender_id = recipient and s.recipient_id = sender)
      -- was sent a bill / payment request, or paid one of its orders
      or exists (select 1 from public.merchant_payment_intents i
                  where i.merchant_user_id = sender::text and i.customer_user_id = recipient::text)
      or exists (select 1 from public.merchant_payments p
                  where p.customer_user_id = recipient::text
                    and (select w from b) <> '' and lower(p.merchant_wallet) = (select w from b))
      -- paid the business straight to its address
      or exists (select 1 from public.activity a
                  where (select w from b) <> '' and (select w from c) <> ''
                    and lower(a.wallet_address) = (select w from b)
                    and lower(a.counterparty_address) = (select w from c)
                    and a.activity_type = 'receive')
$$;
revoke all on function public.chat_business_may_message(uuid, uuid) from public, anon, authenticated;
grant execute on function public.chat_business_may_message(uuid, uuid) to service_role;

-- Same, for a conversation (the messages rule).
create or replace function public.chat_business_may_send(conv uuid, sender uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select coalesce((select public.chat_business_may_message(sender,
           case when c.participant_a = sender then c.participant_b else c.participant_a end)
         from public.conversations c where c.id = conv), true)
$$;
revoke all on function public.chat_business_may_send(uuid, uuid) from public, anon;
grant execute on function public.chat_business_may_send(uuid, uuid) to authenticated, service_role;

-- For the app (the signed-in business): may I message this person?
create or replace function public.chat_can_message(recipient uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select coalesce((select public.chat_business_may_message(u.id, recipient)
                     from public.users u where u.auth_uid = auth.uid()
                     order by (u.account_type = 'business') desc limit 1), true)
$$;
revoke all on function public.chat_can_message(uuid) from public, anon;
grant execute on function public.chat_can_message(uuid) to authenticated;

alter policy msg_insert on public.messages
  with check ((type = 'text'::text)
    and sender_id = any ((select public.my_user_ids())::uuid[])
    and (exists (select 1 from public.conversations c
                  where c.id = messages.conversation_id
                    and (messages.sender_id = c.participant_a or messages.sender_id = c.participant_b)))
    and (not public.chat_blocked_in(conversation_id, sender_id))
    and public.chat_business_may_send(conversation_id, sender_id));

-- ── 2. Mute ─────────────────────────────────────────────────────────────
create table if not exists public.chat_mutes (
  owner_id   uuid not null references public.users(id) on delete cascade,
  muted_id   uuid not null references public.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (owner_id, muted_id),
  check (owner_id <> muted_id)
);
alter table public.chat_mutes enable row level security;
drop policy if exists chat_mutes_select on public.chat_mutes;
drop policy if exists chat_mutes_insert on public.chat_mutes;
drop policy if exists chat_mutes_delete on public.chat_mutes;
create policy chat_mutes_select on public.chat_mutes for select using (owner_id = any ((select public.my_user_ids())::uuid[]));
create policy chat_mutes_insert on public.chat_mutes for insert with check (owner_id = any ((select public.my_user_ids())::uuid[]));
create policy chat_mutes_delete on public.chat_mutes for delete using (owner_id = any ((select public.my_user_ids())::uuid[]));
grant select, insert, delete on public.chat_mutes to authenticated;

-- ── 3. Report ───────────────────────────────────────────────────────────
create table if not exists public.chat_reports (
  id          uuid primary key default gen_random_uuid(),
  reporter_id uuid not null references public.users(id) on delete cascade,
  reported_id uuid not null references public.users(id) on delete cascade,
  reason      text not null check (reason in ('spam', 'scam', 'abuse', 'wrong_charge', 'other')),
  note        text check (note is null or char_length(note) <= 500),
  status      text not null default 'open' check (status in ('open', 'handled')),
  created_at  timestamptz not null default now(),
  handled_at  timestamptz,
  handled_by  uuid,
  check (reporter_id <> reported_id)
);
-- One open report per person per account (a new one replaces it).
create unique index if not exists chat_reports_one_open
  on public.chat_reports (reporter_id, reported_id) where status = 'open';
create index if not exists chat_reports_reported on public.chat_reports (reported_id, created_at desc);
alter table public.chat_reports enable row level security;
revoke all on public.chat_reports from anon, authenticated;

create or replace function public.chat_report(p_reported uuid, p_reason text, p_note text default null, p_block boolean default false)
returns void language plpgsql security definer set search_path = '' as $$
declare me uuid; n text := nullif(left(trim(coalesce(p_note, '')), 500), '');
begin
  select u.id into me from public.users u where u.auth_uid = auth.uid() limit 1;
  if me is null then raise exception 'Sign in first' using errcode = '42501'; end if;
  if p_reported is null or p_reported = me or not exists (select 1 from public.users where id = p_reported) then
    raise exception 'Nothing to report';
  end if;
  if p_reason not in ('spam', 'scam', 'abuse', 'wrong_charge', 'other') then raise exception 'Pick a reason'; end if;
  insert into public.chat_reports (reporter_id, reported_id, reason, note)
  values (me, p_reported, p_reason, n)
  on conflict (reporter_id, reported_id) where status = 'open'
  do update set reason = excluded.reason, note = excluded.note, created_at = now();
  if p_block then
    insert into public.chat_blocks (owner_id, blocked_id) values (me, p_reported) on conflict do nothing;
  end if;
end $$;
revoke all on function public.chat_report(uuid, text, text, boolean) from public, anon;
grant execute on function public.chat_report(uuid, text, text, boolean) to authenticated;

create or replace function public.admin_chat_reports(p_include_handled boolean default false)
returns table(id uuid, reported_id uuid, reported_username text, reported_name text, reported_is_business boolean,
              reporter_username text, reason text, note text, status text, created_at timestamptz,
              reporters_30d int, flagged boolean)
language plpgsql stable security definer set search_path = '' as $$
begin
  if not exists (select 1 from public.admin_users a where a.id = auth.uid()) then
    raise exception 'Admins only' using errcode = '42501';
  end if;
  return query
    select r.id, r.reported_id, ru.username::text, coalesce(ru.store_name, ru.display_name)::text,
           ru.account_type = 'business', pu.username::text, r.reason, r.note, r.status, r.created_at,
           x.n::int, x.n >= 3
      from public.chat_reports r
      join public.users ru on ru.id = r.reported_id
      left join public.users pu on pu.id = r.reporter_id
      cross join lateral (select count(distinct r2.reporter_id) n from public.chat_reports r2
                           where r2.reported_id = r.reported_id and r2.created_at > now() - interval '30 days') x
     where p_include_handled or r.status = 'open'
     order by (x.n >= 3) desc, r.created_at desc
     limit 300;
end $$;
revoke all on function public.admin_chat_reports(boolean) from public, anon;
grant execute on function public.admin_chat_reports(boolean) to authenticated;

create or replace function public.admin_handle_chat_report(p_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not exists (select 1 from public.admin_users a where a.id = auth.uid()) then
    raise exception 'Admins only' using errcode = '42501';
  end if;
  update public.chat_reports set status = 'handled', handled_at = now(), handled_by = auth.uid()
   where id = p_id and status = 'open';
end $$;
revoke all on function public.admin_handle_chat_report(uuid) from public, anon;
grant execute on function public.admin_handle_chat_report(uuid) to authenticated;

commit;
