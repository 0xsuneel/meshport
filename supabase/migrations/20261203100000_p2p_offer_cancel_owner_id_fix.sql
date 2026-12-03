-- P2P offer cancel was rejected for every normal owner.
--
-- p2p_offers.user_id stores the app user id (public.users.id). The trigger
-- below compared it with auth.uid(), which is a DIFFERENT id (public.users.auth_uid
-- maps one to the other, see p2p_current_user_id()). The two never matched, so
-- every owner's cancel failed with "Only the offer's own owner or an admin can
-- cancel this offer." (HTTP 400) while the row-level-security policy, which
-- already uses p2p_current_user_id(), let the request through.
create or replace function public.p2p_enforce_offer_cancellation()
returns trigger
language plpgsql
set search_path to 'public'
as $function$
declare
  is_owner boolean;
  is_admin boolean;
begin
  if NEW.status = 'cancelled' and OLD.status is distinct from 'cancelled' then
    -- auth.uid() is NULL under service-role access: privileged, not "no one".
    if auth.uid() is null then
      return NEW;
    end if;

    is_owner := (public.p2p_current_user_id() = OLD.user_id)
             or (auth.uid()::text = OLD.user_id);
    is_admin := exists (select 1 from public.admin_users where id = auth.uid());

    if not (is_owner or is_admin) then
      raise exception
        'Only the offer''s own owner or an admin can cancel this offer.'
        using errcode = '22023';
    end if;
  end if;

  return NEW;
end;
$function$;
