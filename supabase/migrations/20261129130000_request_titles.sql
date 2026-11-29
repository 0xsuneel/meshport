-- Request titles, the same for personal and business accounts (29 Nov):
-- the payer's side "Request Paid", the side that asked "Payment Received"
-- (was "Payment Request Paid" / "Request Received" / "Charge Received").
create or replace function public.merchant_order_title(p_kind text, p_personal boolean, p_order text, p_paid boolean)
returns text language sql immutable set search_path to '' as $function$
  select case
      when p_kind = 'shop' then (case when p_paid then 'Payment Paid' else 'Payment' end)
      when p_kind = 'invoice' then (case when p_paid then 'Paid Bill' else 'Bill' end)
      else (case when p_paid then 'Request Paid' else 'Payment Request' end)
    end
$function$;

create or replace function public.merchant_order_received_title(p_kind text, p_personal boolean, p_order text)
returns text language sql immutable set search_path to '' as $function$
  select case
      when p_kind = 'invoice' then 'Bill Received'
      else 'Payment Received'
    end
$function$;
