-- Staff can decline an invite (Work → a shop's invite → Decline). The invite
-- is removed and the owner gets a notification. Only an invite still waiting
-- (not a job already accepted) and only by the person invited.
create or replace function public.business_staff_decline(p_id uuid)
returns void language plpgsql security definer set search_path to '' as $function$
declare r public.business_staff; owner_id uuid; who text;
begin
  delete from public.business_staff
   where id = p_id and staff_auth_uid = auth.uid() and status = 'invited'
  returning * into r;
  if r.id is null then raise exception 'Invite not found'; end if;
  select u.id into owner_id from public.users u where u.auth_uid = r.owner_auth_uid limit 1;
  who := coalesce(nullif(r.staff_username, ''), 'Someone');
  if owner_id is not null then
    insert into public.notifications (user_id, type, title, message, read)
    values (owner_id::text, 'staff_invite_declined', 'Invite declined',
            regexp_replace(who, '\.arc$', '') || '.arc declined your invite to work as a ' || r.role || '.', false);
  end if;
end $function$;
revoke execute on function public.business_staff_decline(uuid) from anon, public;
grant execute on function public.business_staff_decline(uuid) to authenticated;
