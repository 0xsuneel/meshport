-- Business categories v2 (29 Nov, like Paytm's category & sub-category,
-- MeshPort's own list for any country): 16 main categories, ~140
-- sub-categories (src/lib/businessCategories.ts). What's saved is now the
-- sub-category's id ("health.dentist"); earlier names map to theirs.

-- Merchant category code per sub-category id (and earlier names) - generated
-- from the app's list (businessCategories.test.ts checks they match).
create or replace function public.business_mcc(p_category text)
returns text language sql immutable set search_path to '' as $function$
  select coalesce((select m.mcc from (values ('shop.grocery', '5411'), ('shop.convenience', '5499'), ('shop.general', '5311'), ('shop.meat', '5422'), ('shop.clothing', '5651'), ('shop.footwear', '5661'), ('shop.electronics', '5732'), ('shop.phones', '4812'), ('shop.computers', '5732'), ('shop.hardware', '5251'), ('shop.home', '5712'), ('shop.beauty', '5977'), ('shop.jewellery', '5944'), ('shop.books', '5942'), ('shop.toys', '5945'), ('shop.sports', '5941'), ('shop.florist', '5992'), ('shop.pets', '5995'), ('shop.gifts', '5947'), ('shop.online', '5999'), ('shop.stall', '5499'), ('shop.kiosk', '5499'), ('food.restaurant', '5812'), ('food.cafe', '5814'), ('food.bakery', '5462'), ('food.fastfood', '5814'), ('food.juice', '5814'), ('food.desserts', '5814'), ('food.sweets', '5441'), ('food.truck', '5814'), ('food.catering', '5811'), ('food.cloudkitchen', '5812'), ('beauty.salon', '7230'), ('beauty.barber', '7230'), ('beauty.spa', '7298'), ('beauty.nails', '7230'), ('beauty.tattoo', '7299'), ('beauty.tailor', '5697'), ('beauty.laundry', '7210'), ('health.clinic', '8011'), ('health.dentist', '8021'), ('health.hospital', '8062'), ('health.pharmacy', '5912'), ('health.optician', '8043'), ('health.optometrist', '8042'), ('health.physio', '8049'), ('health.lab', '8071'), ('health.homecare', '8050'), ('health.vet', '0742'), ('health.gym', '7997'), ('health.yoga', '7298'), ('edu.tutoring', '8299'), ('edu.school', '8211'), ('edu.college', '8220'), ('edu.language', '8299'), ('edu.arts', '8299'), ('edu.driving', '8299'), ('edu.online', '8299'), ('edu.skills', '8249'), ('travel.hotel', '7011'), ('travel.guesthouse', '7011'), ('travel.hostel', '7011'), ('travel.rental', '7011'), ('travel.camping', '7033'), ('travel.agent', '4722'), ('travel.tours', '7991'), ('transport.taxi', '4121'), ('transport.courier', '4215'), ('transport.moving', '4214'), ('transport.bus', '4131'), ('transport.boat', '4411'), ('transport.carrental', '7512'), ('transport.parking', '7523'), ('vehicles.cardealer', '5511'), ('vehicles.bikedealer', '5571'), ('vehicles.bicycle', '5940'), ('vehicles.garage', '7538'), ('vehicles.parts', '5533'), ('vehicles.tyres', '5532'), ('vehicles.carwash', '7542'), ('vehicles.ev', '5552'), ('vehicles.towing', '7549'), ('home.plumber', '1711'), ('home.electrician', '1731'), ('home.carpenter', '1750'), ('home.painter', '1799'), ('home.cleaning', '7349'), ('home.pest', '7342'), ('home.appliance', '7623'), ('home.devicerepair', '7622'), ('home.builder', '1520'), ('home.garden', '0780'), ('prof.software', '7372'), ('prof.design', '7333'), ('prof.marketing', '7311'), ('prof.consulting', '7392'), ('prof.accounting', '8931'), ('prof.legal', '8111'), ('prof.architect', '8911'), ('prof.photo', '7221'), ('prof.printing', '2741'), ('prof.recruitment', '7361'), ('prof.other', '7299'), ('free.freelancer', '8999'), ('free.creator', '7299'), ('free.developer', '7372'), ('free.artist', '7299'), ('free.musician', '7929'), ('free.writer', '8999'), ('free.coach', '8299'), ('events.tickets', '7922'), ('events.cinema', '7832'), ('events.concerts', '7929'), ('events.club', '7997'), ('events.gaming', '7994'), ('events.park', '7996'), ('events.museum', '7991'), ('events.bowling', '7933'), ('digital.apps', '5817'), ('digital.games', '5816'), ('digital.giftcards', '5815'), ('digital.media', '5815'), ('digital.subscriptions', '5968'), ('digital.nft', '5815'), ('digital.web3', '7372'), ('b2b.distributor', '5099'), ('b2b.manufacturer', '5199'), ('b2b.supplier', '5199'), ('b2b.trade', '5099'), ('b2b.produce', '5199'), ('b2b.agri', '5261'), ('b2b.office', '5111'), ('property.rentals', '6513'), ('property.coworking', '6513'), ('property.agent', '6513'), ('property.management', '6513'), ('property.developer', '1520'), ('np.charity', '8398'), ('np.worship', '8661'), ('np.fundraising', '8398'), ('np.community', '8641'), ('np.club', '8699'), ('Retail store', '5311'), ('Grocery / Supermarket', '5411'), ('Restaurant / Café', '5812'), ('Online shop', '5999'), ('Pharmacy', '5912'), ('Salon / Beauty', '7230'), ('Clinic / Healthcare', '8011'), ('Education / Tutoring', '8299'), ('Hotel / Stay', '7011'), ('Events / Tickets', '7922'), ('Repair / Workshop', '7623'), ('Transport / Delivery', '4215'), ('Services', '7299'), ('Freelancer', '8999'), ('Kiosk / Counter', '5499'), ('Non-profit / Donations', '8398'), ('Wholesale', '5099'), ('Other', '7299')) as m(k, mcc) where m.k = trim(coalesce(p_category, ''))), '5999')
$function$;
grant execute on function public.business_mcc(text) to anon, authenticated, service_role;

-- Earlier names → sub-category ids, on applications and stores.
create or replace function public.business_category_v2(p text)
returns text language sql immutable set search_path to '' as $function$
  select case trim(coalesce(p, ''))
    when 'Retail store' then 'shop.general'
    when 'Grocery / Supermarket' then 'shop.grocery'
    when 'Restaurant / Café' then 'food.restaurant'
    when 'Online shop' then 'shop.online'
    when 'Pharmacy' then 'health.pharmacy'
    when 'Salon / Beauty' then 'beauty.salon'
    when 'Clinic / Healthcare' then 'health.clinic'
    when 'Education / Tutoring' then 'edu.tutoring'
    when 'Hotel / Stay' then 'travel.hotel'
    when 'Events / Tickets' then 'events.tickets'
    when 'Repair / Workshop' then 'home.appliance'
    when 'Transport / Delivery' then 'transport.courier'
    when 'Services' then 'prof.other'
    when 'Freelancer' then 'free.freelancer'
    when 'Kiosk / Counter' then 'shop.kiosk'
    when 'Non-profit / Donations' then 'np.charity'
    when 'Wholesale' then 'b2b.distributor'
    when 'Other' then 'prof.other'
    else p end
$function$;
