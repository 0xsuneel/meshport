-- Earn deposits / withdrawals (15 Dec 2026) are saved as activity_type 'earn'.
ALTER TABLE public.activity DROP CONSTRAINT activity_activity_type_check;
ALTER TABLE public.activity ADD CONSTRAINT activity_activity_type_check
  CHECK (activity_type = ANY (ARRAY['send','receive','swap','bridge','claim','deposit','withdraw','bulk','p2p_sell_order','p2p_refund','p2p_purchase','earn']::text[]));
