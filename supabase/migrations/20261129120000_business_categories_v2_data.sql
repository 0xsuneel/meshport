-- Business categories v2: earlier names on applications and stores become
-- sub-category ids ("Restaurant / Café" → "food.restaurant"). Applied once
-- the app that reads ids is live (it also still reads the earlier names).

-- The application's category is locked by its trigger: lift it for this one update.
alter table public.merchant_applications disable trigger user;
update public.merchant_applications set business_type = public.business_category_v2(business_type)
 where business_type is distinct from public.business_category_v2(business_type);
alter table public.merchant_applications enable trigger user;
update public.business_stores set type = public.business_category_v2(type)
 where type is distinct from public.business_category_v2(type);
