// Business categories (29 Nov, like Paytm's "Select Business Category &
// Sub-Category" - MeshPort's own list, for any country): 16 main categories
// and their sub-categories. Only businesses that can take USDC: nothing USDC
// may not be used for (gambling, alcohol / tobacco / cannabis, weapons,
// adult, payday lending, money exchange), no government payments, no brands.
//
// What's saved (a store's type, the application's business type) is the
// sub-category's id ("health.dentist"). Earlier names ("Restaurant / Café")
// still read as their sub-category (LEGACY).
//
// Each main category brings its own words (BizTerms: Patients, Guests,
// Clinics, Bookings…); a sub-category can change a few. Each sub-category has
// its merchant category code (ISO 18245) - the database's business_mcc()
// is generated from this list (businessMccSql).
import { useSyncExternalStore } from 'react'
import { useMerchant } from '@/lib/merchant'

export interface BizTerms {
  /** "Orders" / "Invoices" / "Bookings" */ orders: string
  /** "order" / "invoice" */ order: string
  /** "Customers" / "Guests" / "Patients" */ customers: string
  /** "Customer" / "Guest" / "Patient" */ customer: string
  /** "Shops" / "Clinics" / "Outlets" */ stores: string
}

export type MainCategoryId =
  | 'shop' | 'food' | 'beauty' | 'health' | 'edu' | 'travel' | 'transport' | 'vehicles'
  | 'home' | 'prof' | 'free' | 'events' | 'digital' | 'b2b' | 'property' | 'np'

export interface MainCategory {
  id: MainCategoryId
  label: string
  /** Icon name (lucide) - the picker maps it. */
  icon: string
  tint: 'mint' | 'butter' | 'peach' | 'sky'
  terms: BizTerms
  /** Sign-up asks the name in its words: [label, example]. */
  nameAsk: [string, string]
  /** What a customer's payment card says it was for ("visit", "order"). */
  paidFor: string
}

export interface SubCategory {
  id: string
  main: MainCategoryId
  label: string
  mcc: string
  icon?: string
  /** Words that find it in search. */
  keywords?: string
  terms?: Partial<BizTerms>
  nameAsk?: [string, string]
}

const T = (orders: string, order: string, customers: string, customer: string, stores: string): BizTerms => ({ orders, order, customers, customer, stores })

export const MAIN_CATEGORIES: MainCategory[] = [
  { id: 'shop', label: 'Shopping', icon: 'ShoppingBag', tint: 'mint', terms: T('Orders', 'order', 'Customers', 'Customer', 'Shops'), nameAsk: ['Shop name', 'Main Street Store'], paidFor: 'Shopping' },
  { id: 'food', label: 'Food & drinks', icon: 'UtensilsCrossed', tint: 'butter', terms: T('Orders', 'order', 'Guests', 'Guest', 'Outlets'), nameAsk: ['Restaurant name', 'Corner Café'], paidFor: 'Food & drinks' },
  { id: 'beauty', label: 'Beauty & personal care', icon: 'Scissors', tint: 'peach', terms: T('Bookings', 'booking', 'Clients', 'Client', 'Branches'), nameAsk: ['Salon name', 'Glow Salon'], paidFor: 'Appointment' },
  { id: 'health', label: 'Health & wellness', icon: 'Stethoscope', tint: 'sky', terms: T('Bills', 'bill', 'Patients', 'Patient', 'Clinics'), nameAsk: ['Clinic name', 'Bright Smile Clinic'], paidFor: 'Visit' },
  { id: 'edu', label: 'Education', icon: 'GraduationCap', tint: 'butter', terms: T('Fees', 'fee', 'Students', 'Student', 'Centres'), nameAsk: ['Institute name', 'Bright Minds Academy'], paidFor: 'Fees' },
  { id: 'travel', label: 'Hotels & travel', icon: 'BedDouble', tint: 'sky', terms: T('Bookings', 'booking', 'Guests', 'Guest', 'Properties'), nameAsk: ['Property name', 'Lakeview Stay'], paidFor: 'Booking' },
  { id: 'transport', label: 'Transport & delivery', icon: 'Truck', tint: 'mint', terms: T('Trips', 'trip', 'Riders', 'Rider', 'Branches'), nameAsk: ['Business name', 'Swift Couriers'], paidFor: 'Trip' },
  { id: 'vehicles', label: 'Vehicles', icon: 'Car', tint: 'peach', terms: T('Jobs', 'job', 'Customers', 'Customer', 'Workshops'), nameAsk: ['Garage name', 'City Auto Care'], paidFor: 'Service' },
  { id: 'home', label: 'Home & repair services', icon: 'Wrench', tint: 'butter', terms: T('Jobs', 'job', 'Clients', 'Client', 'Branches'), nameAsk: ['Business name', 'QuickFix Repairs'], paidFor: 'Job' },
  { id: 'prof', label: 'Professional services', icon: 'Briefcase', tint: 'sky', terms: T('Invoices', 'invoice', 'Clients', 'Client', 'Offices'), nameAsk: ['Business name', 'Northwind Studio'], paidFor: 'Invoice' },
  { id: 'free', label: 'Freelancers & creators', icon: 'PenTool', tint: 'peach', terms: T('Invoices', 'invoice', 'Clients', 'Client', 'Workspaces'), nameAsk: ['Your name or brand', 'Anita Designs'], paidFor: 'Work' },
  { id: 'events', label: 'Events & entertainment', icon: 'Ticket', tint: 'mint', terms: T('Tickets', 'ticket', 'Attendees', 'Attendee', 'Venues'), nameAsk: ['Organiser name', 'City Music Fest'], paidFor: 'Tickets' },
  { id: 'digital', label: 'Digital goods', icon: 'MonitorSmartphone', tint: 'sky', terms: T('Orders', 'order', 'Customers', 'Customer', 'Stores'), nameAsk: ['Store name', 'Pixel Market'], paidFor: 'Digital order' },
  { id: 'b2b', label: 'Wholesale & B2B', icon: 'Boxes', tint: 'butter', terms: T('Orders', 'order', 'Buyers', 'Buyer', 'Warehouses'), nameAsk: ['Business name', 'Metro Traders'], paidFor: 'Order' },
  { id: 'property', label: 'Real estate', icon: 'Building2', tint: 'peach', terms: T('Rents', 'rent', 'Tenants', 'Tenant', 'Properties'), nameAsk: ['Business name', 'Harbour Homes'], paidFor: 'Rent' },
  { id: 'np', label: 'Non-profit & community', icon: 'HeartHandshake', tint: 'mint', terms: T('Donations', 'donation', 'Donors', 'Donor', 'Branches'), nameAsk: ['Organisation name', 'Hope Foundation'], paidFor: 'Donation' },
]

const S = (main: MainCategoryId, key: string, label: string, mcc: string, more: Partial<SubCategory> = {}): SubCategory => ({ id: `${main}.${key}`, main, label, mcc, ...more })

export const SUB_CATEGORIES: SubCategory[] = [
  // Shopping
  S('shop', 'grocery', 'Grocery & supermarket', '5411', { icon: 'Apple', keywords: 'supermarket groceries vegetables fruits kirana mart' }),
  S('shop', 'convenience', 'Convenience store', '5499', { icon: 'Store', keywords: 'mini mart corner shop 24 hours' }),
  S('shop', 'general', 'General store', '5311', { icon: 'Store', keywords: 'retail department variety' }),
  S('shop', 'meat', 'Meat & fish', '5422', { icon: 'Beef', keywords: 'butcher seafood poultry' }),
  S('shop', 'clothing', 'Clothing & fashion', '5651', { icon: 'Shirt', keywords: 'apparel boutique garments' }),
  S('shop', 'footwear', 'Footwear', '5661', { icon: 'Footprints', keywords: 'shoes sandals' }),
  S('shop', 'electronics', 'Electronics', '5732', { icon: 'Monitor', keywords: 'tv appliances gadgets' }),
  S('shop', 'phones', 'Mobile phones & accessories', '4812', { icon: 'Smartphone', keywords: 'mobile sim chargers' }),
  S('shop', 'computers', 'Computers & laptops', '5732', { icon: 'Laptop', keywords: 'pc it accessories' }),
  S('shop', 'hardware', 'Hardware & tools', '5251', { icon: 'Hammer', keywords: 'paint building supplies' }),
  S('shop', 'home', 'Home & furniture', '5712', { icon: 'Sofa', keywords: 'decor kitchen furnishing' }),
  S('shop', 'beauty', 'Beauty & cosmetics', '5977', { icon: 'Sparkles', keywords: 'makeup skincare perfume' }),
  S('shop', 'jewellery', 'Jewellery & watches', '5944', { icon: 'Gem', keywords: 'jewelry gold silver clocks' }),
  S('shop', 'books', 'Books & stationery', '5942', { icon: 'BookOpen', keywords: 'bookstore office supplies newspapers' }),
  S('shop', 'toys', 'Toys & baby', '5945', { icon: 'ToyBrick', keywords: 'games kids children' }),
  S('shop', 'sports', 'Sports & outdoors', '5941', { icon: 'Dumbbell', keywords: 'fitness equipment camping' }),
  S('shop', 'florist', 'Florist & plants', '5992', { icon: 'Flower2', keywords: 'flowers nursery garden' }),
  S('shop', 'pets', 'Pet shop', '5995', { icon: 'PawPrint', keywords: 'pet food supplies' }),
  S('shop', 'gifts', 'Gifts & souvenirs', '5947', { icon: 'Gift', keywords: 'cards novelty' }),
  S('shop', 'online', 'Online shop', '5999', { icon: 'ShoppingCart', keywords: 'ecommerce website instagram' }),
  S('shop', 'stall', 'Market stall', '5499', { icon: 'Tag', keywords: 'street vendor hawker', terms: { stores: 'Stalls' }, nameAsk: ['Stall name', 'Fresh Corner Stall'] }),
  S('shop', 'kiosk', 'Kiosk & counter', '5499', { icon: 'Store', keywords: 'booth counter', terms: { stores: 'Counters' }, nameAsk: ['Kiosk name', 'Corner Kiosk'] }),
  // Food & drinks
  S('food', 'restaurant', 'Restaurant', '5812', { icon: 'UtensilsCrossed', keywords: 'dining eatery' }),
  S('food', 'cafe', 'Café & coffee', '5814', { icon: 'Coffee', keywords: 'coffee tea shop', nameAsk: ['Café name', 'Corner Café'] }),
  S('food', 'bakery', 'Bakery', '5462', { icon: 'Croissant', keywords: 'cakes bread pastry', nameAsk: ['Bakery name', 'Golden Crust Bakery'] }),
  S('food', 'fastfood', 'Fast food', '5814', { icon: 'Pizza', keywords: 'burgers pizza takeaway quick service' }),
  S('food', 'juice', 'Juice & smoothies', '5814', { icon: 'CupSoda', keywords: 'drinks shakes bubble tea' }),
  S('food', 'desserts', 'Ice cream & desserts', '5814', { icon: 'IceCream', keywords: 'gelato sweets' }),
  S('food', 'sweets', 'Sweets & confectionery', '5441', { icon: 'Candy', keywords: 'candy chocolates dry fruits' }),
  S('food', 'truck', 'Food truck & stall', '5814', { icon: 'Truck', keywords: 'street food cart', terms: { stores: 'Stalls' } }),
  S('food', 'catering', 'Catering', '5811', { icon: 'ChefHat', keywords: 'events tiffin meals', terms: { orders: 'Orders', customers: 'Clients', customer: 'Client' } }),
  S('food', 'cloudkitchen', 'Cloud kitchen', '5812', { icon: 'Soup', keywords: 'delivery only home kitchen', terms: { customers: 'Customers', customer: 'Customer', stores: 'Kitchens' } }),
  // Beauty & personal care
  S('beauty', 'salon', 'Hair & beauty salon', '7230', { icon: 'Scissors', keywords: 'hairdresser parlour' }),
  S('beauty', 'barber', 'Barber', '7230', { icon: 'Scissors', keywords: 'barbershop shave', nameAsk: ['Barbershop name', 'Sharp Cuts'] }),
  S('beauty', 'spa', 'Spa & massage', '7298', { icon: 'Leaf', keywords: 'wellness massage therapy', nameAsk: ['Spa name', 'Serene Spa'] }),
  S('beauty', 'nails', 'Nails & lashes', '7230', { icon: 'Sparkle', keywords: 'manicure pedicure' }),
  S('beauty', 'tattoo', 'Tattoo & piercing', '7299', { icon: 'PenTool', keywords: 'ink studio', nameAsk: ['Studio name', 'Black Ink Studio'] }),
  S('beauty', 'tailor', 'Tailor & alterations', '5697', { icon: 'Shirt', keywords: 'stitching sewing boutique', terms: { orders: 'Orders' }, nameAsk: ['Shop name', 'Fine Stitch Tailors'] }),
  S('beauty', 'laundry', 'Laundry & dry cleaning', '7210', { icon: 'WashingMachine', keywords: 'ironing wash', terms: { orders: 'Orders', customers: 'Customers', customer: 'Customer' }, nameAsk: ['Laundry name', 'Fresh Press Laundry'] }),
  // Health & wellness
  S('health', 'clinic', 'Clinic & doctor', '8011', { icon: 'Stethoscope', keywords: 'doctor gp physician medical' }),
  S('health', 'dentist', 'Dentist', '8021', { icon: 'Smile', keywords: 'dental teeth orthodontist' }),
  S('health', 'hospital', 'Hospital', '8062', { icon: 'Building2', keywords: 'medical centre emergency', terms: { stores: 'Hospitals' }, nameAsk: ['Hospital name', 'City Care Hospital'] }),
  S('health', 'pharmacy', 'Pharmacy', '5912', { icon: 'Pill', keywords: 'chemist drugstore medicines', terms: { orders: 'Orders', customers: 'Customers', customer: 'Customer', stores: 'Branches' }, nameAsk: ['Pharmacy name', 'City Pharmacy'] }),
  S('health', 'optician', 'Optician & eyewear', '8043', { icon: 'Glasses', keywords: 'glasses spectacles lenses', terms: { orders: 'Orders', customers: 'Customers', customer: 'Customer', stores: 'Branches' } }),
  S('health', 'optometrist', 'Eye doctor', '8042', { icon: 'Eye', keywords: 'optometrist ophthalmologist eye test' }),
  S('health', 'physio', 'Physiotherapy', '8049', { icon: 'Bone', keywords: 'chiropractor osteopath rehab' }),
  S('health', 'lab', 'Lab & diagnostics', '8071', { icon: 'Microscope', keywords: 'blood test scan pathology', nameAsk: ['Lab name', 'Clear Diagnostics'] }),
  S('health', 'homecare', 'Home care & nursing', '8050', { icon: 'HeartPulse', keywords: 'nurse elder care caregiver' }),
  S('health', 'vet', 'Vet', '0742', { icon: 'PawPrint', keywords: 'veterinary animal pet clinic', terms: { customers: 'Pet owners', customer: 'Pet owner' }, nameAsk: ['Clinic name', 'Happy Paws Vet'] }),
  S('health', 'gym', 'Gym & fitness', '7997', { icon: 'Dumbbell', keywords: 'fitness centre crossfit', terms: { orders: 'Memberships', order: 'membership', customers: 'Members', customer: 'Member', stores: 'Gyms' }, nameAsk: ['Gym name', 'Iron Peak Gym'] }),
  S('health', 'yoga', 'Yoga & wellness', '7298', { icon: 'Leaf', keywords: 'meditation pilates', terms: { orders: 'Classes', order: 'class', customers: 'Members', customer: 'Member', stores: 'Studios' }, nameAsk: ['Studio name', 'Calm Yoga Studio'] }),
  // Education
  S('edu', 'tutoring', 'Tutoring & coaching', '8299', { icon: 'Pencil', keywords: 'tuition classes exam prep' }),
  S('edu', 'school', 'School', '8211', { icon: 'School', keywords: 'kindergarten primary high school', terms: { stores: 'Campuses' }, nameAsk: ['School name', 'Greenfield School'] }),
  S('edu', 'college', 'College & university', '8220', { icon: 'Landmark', keywords: 'university higher education', terms: { stores: 'Campuses' }, nameAsk: ['College name', 'Riverside College'] }),
  S('edu', 'language', 'Language classes', '8299', { icon: 'Languages', keywords: 'english spanish ielts' }),
  S('edu', 'arts', 'Music, dance & art classes', '8299', { icon: 'Music', keywords: 'dance music art karate swimming', terms: { stores: 'Studios' } }),
  S('edu', 'driving', 'Driving school', '8299', { icon: 'Car', keywords: 'driving lessons licence' }),
  S('edu', 'online', 'Online courses', '8299', { icon: 'Laptop', keywords: 'e-learning bootcamp webinar', terms: { stores: 'Academies' } }),
  S('edu', 'skills', 'Skills & vocational training', '8249', { icon: 'Wrench', keywords: 'trade school certification' }),
  // Hotels & travel
  S('travel', 'hotel', 'Hotel', '7011', { icon: 'Hotel', keywords: 'resort lodge motel', nameAsk: ['Hotel name', 'Lakeview Hotel'] }),
  S('travel', 'guesthouse', 'Guesthouse & B&B', '7011', { icon: 'Home', keywords: 'homestay bed and breakfast' }),
  S('travel', 'hostel', 'Hostel', '7011', { icon: 'BedDouble', keywords: 'backpackers dorm' }),
  S('travel', 'rental', 'Holiday rental', '7011', { icon: 'KeyRound', keywords: 'villa apartment airbnb' }),
  S('travel', 'camping', 'Camping & caravan park', '7033', { icon: 'Tent', keywords: 'campsite glamping' }),
  S('travel', 'agent', 'Travel agent', '4722', { icon: 'Plane', keywords: 'tickets visas packages', terms: { stores: 'Offices' }, nameAsk: ['Agency name', 'Blue Sky Travels'] }),
  S('travel', 'tours', 'Tours & activities', '7991', { icon: 'Map', keywords: 'guide sightseeing excursions', terms: { orders: 'Bookings', customers: 'Travellers', customer: 'Traveller', stores: 'Offices' } }),
  // Transport & delivery
  S('transport', 'taxi', 'Taxi & ride', '4121', { icon: 'CarTaxiFront', keywords: 'cab ride auto rickshaw' }),
  S('transport', 'courier', 'Courier & delivery', '4215', { icon: 'Package', keywords: 'parcel shipping last mile', terms: { orders: 'Deliveries', order: 'delivery', customers: 'Customers', customer: 'Customer' } }),
  S('transport', 'moving', 'Moving & freight', '4214', { icon: 'Truck', keywords: 'packers movers trucking cargo', terms: { orders: 'Jobs', order: 'job', customers: 'Customers', customer: 'Customer' } }),
  S('transport', 'bus', 'Bus & coach', '4131', { icon: 'Bus', keywords: 'coach shuttle', terms: { customers: 'Passengers', customer: 'Passenger' } }),
  S('transport', 'boat', 'Boat & ferry', '4411', { icon: 'Sailboat', keywords: 'ferry cruise water taxi', terms: { customers: 'Passengers', customer: 'Passenger' } }),
  S('transport', 'carrental', 'Car & bike rental', '7512', { icon: 'KeyRound', keywords: 'self drive scooter hire', terms: { orders: 'Rentals', order: 'rental', customers: 'Customers', customer: 'Customer' } }),
  S('transport', 'parking', 'Parking', '7523', { icon: 'ParkingCircle', keywords: 'car park garage', terms: { orders: 'Tickets', order: 'ticket', customers: 'Drivers', customer: 'Driver', stores: 'Car parks' } }),
  // Vehicles
  S('vehicles', 'cardealer', 'Car dealer', '5511', { icon: 'Car', keywords: 'new used cars showroom', terms: { orders: 'Orders', order: 'order', stores: 'Showrooms' }, nameAsk: ['Dealership name', 'City Motors'] }),
  S('vehicles', 'bikedealer', 'Motorbike & scooter dealer', '5571', { icon: 'Bike', keywords: 'motorcycle two wheeler', terms: { orders: 'Orders', order: 'order', stores: 'Showrooms' }, nameAsk: ['Dealership name', 'Ride Motors'] }),
  S('vehicles', 'bicycle', 'Bicycle shop', '5940', { icon: 'Bike', keywords: 'cycles ebike repair', terms: { stores: 'Shops' }, nameAsk: ['Shop name', 'Spoke Cycles'] }),
  S('vehicles', 'garage', 'Garage & repair', '7538', { icon: 'Wrench', keywords: 'mechanic service centre auto repair' }),
  S('vehicles', 'parts', 'Spare parts & accessories', '5533', { icon: 'Cog', keywords: 'auto parts batteries', terms: { orders: 'Orders', order: 'order', stores: 'Shops' }, nameAsk: ['Shop name', 'AutoParts Hub'] }),
  S('vehicles', 'tyres', 'Tyres', '5532', { icon: 'CircleDot', keywords: 'tires wheel alignment', terms: { stores: 'Shops' } }),
  S('vehicles', 'carwash', 'Car wash & detailing', '7542', { icon: 'Droplets', keywords: 'cleaning polish', terms: { orders: 'Washes', order: 'wash', stores: 'Stations' } }),
  S('vehicles', 'ev', 'EV charging', '5552', { icon: 'Plug', keywords: 'electric vehicle charger', terms: { orders: 'Charges', order: 'charge', customers: 'Drivers', customer: 'Driver', stores: 'Stations' }, nameAsk: ['Network name', 'VoltPoint Charging'] }),
  S('vehicles', 'towing', 'Towing & roadside help', '7549', { icon: 'Truck', keywords: 'breakdown recovery' }),
  // Home & repair services
  S('home', 'plumber', 'Plumber', '1711', { icon: 'Droplets', keywords: 'plumbing pipes heating' }),
  S('home', 'electrician', 'Electrician', '1731', { icon: 'Zap', keywords: 'wiring electrical' }),
  S('home', 'carpenter', 'Carpenter', '1750', { icon: 'Hammer', keywords: 'woodwork furniture repair' }),
  S('home', 'painter', 'Painter & decorator', '1799', { icon: 'Paintbrush', keywords: 'painting wallpaper' }),
  S('home', 'cleaning', 'Cleaning', '7349', { icon: 'SprayCan', keywords: 'housekeeping janitorial maid' }),
  S('home', 'pest', 'Pest control', '7342', { icon: 'Bug', keywords: 'termite fumigation' }),
  S('home', 'appliance', 'AC & appliance repair', '7623', { icon: 'AirVent', keywords: 'air conditioner fridge washing machine', terms: { stores: 'Workshops' } }),
  S('home', 'devicerepair', 'Phone & computer repair', '7622', { icon: 'Smartphone', keywords: 'screen laptop electronics repair', terms: { stores: 'Workshops' } }),
  S('home', 'builder', 'Builder & renovation', '1520', { icon: 'Shovel', keywords: 'construction contractor masonry' }),
  S('home', 'garden', 'Gardening & landscaping', '0780', { icon: 'Leaf', keywords: 'lawn landscaping' }),
  // Professional services
  S('prof', 'software', 'Software & web', '7372', { icon: 'Code', keywords: 'it development websites apps hosting' }),
  S('prof', 'design', 'Design & creative', '7333', { icon: 'Palette', keywords: 'graphic branding ux' }),
  S('prof', 'marketing', 'Marketing & advertising', '7311', { icon: 'Megaphone', keywords: 'ads social media pr' }),
  S('prof', 'consulting', 'Consulting', '7392', { icon: 'Briefcase', keywords: 'management business advisory' }),
  S('prof', 'accounting', 'Accounting & tax', '8931', { icon: 'Calculator', keywords: 'bookkeeping audit tax filing' }),
  S('prof', 'legal', 'Legal services', '8111', { icon: 'Scale', keywords: 'lawyer attorney notary' }),
  S('prof', 'architect', 'Architect & interiors', '8911', { icon: 'Ruler', keywords: 'interior design engineering' }),
  S('prof', 'photo', 'Photography & video', '7221', { icon: 'Camera', keywords: 'wedding photographer studio videography', terms: { orders: 'Bookings', order: 'booking', stores: 'Studios' } }),
  S('prof', 'printing', 'Printing & copying', '2741', { icon: 'Printer', keywords: 'print shop photocopy signage', terms: { orders: 'Orders', order: 'order', customers: 'Customers', customer: 'Customer', stores: 'Shops' } }),
  S('prof', 'recruitment', 'Recruitment & staffing', '7361', { icon: 'Users', keywords: 'hiring manpower agency' }),
  S('prof', 'other', 'Other services', '7299', { icon: 'Briefcase', keywords: 'services misc' }),
  // Freelancers & creators
  S('free', 'freelancer', 'Freelancer', '8999', { icon: 'PenTool', keywords: 'independent contractor gig' }),
  S('free', 'creator', 'Content creator', '7299', { icon: 'Camera', keywords: 'youtuber influencer streamer', terms: { customers: 'Supporters', customer: 'Supporter' } }),
  S('free', 'developer', 'Developer', '7372', { icon: 'Code', keywords: 'programmer engineer web3 smart contracts' }),
  S('free', 'artist', 'Artist & illustrator', '7299', { icon: 'Palette', keywords: 'painter art commissions' }),
  S('free', 'musician', 'Musician & DJ', '7929', { icon: 'Mic', keywords: 'band singer performer', terms: { orders: 'Bookings', order: 'booking' } }),
  S('free', 'writer', 'Writer & translator', '8999', { icon: 'Pencil', keywords: 'copywriter editor translation' }),
  S('free', 'coach', 'Coach & trainer', '8299', { icon: 'Users', keywords: 'personal trainer life coach mentor', terms: { orders: 'Sessions', order: 'session' } }),
  // Events & entertainment
  S('events', 'tickets', 'Events & tickets', '7922', { icon: 'Ticket', keywords: 'event organiser conference' }),
  S('events', 'cinema', 'Cinema & theatre', '7832', { icon: 'Clapperboard', keywords: 'movies plays shows' }),
  S('events', 'concerts', 'Concerts & festivals', '7929', { icon: 'Music', keywords: 'live music gig' }),
  S('events', 'club', 'Sports club & venue', '7997', { icon: 'Dumbbell', keywords: 'turf court golf swimming', terms: { orders: 'Bookings', order: 'booking', customers: 'Members', customer: 'Member' } }),
  S('events', 'gaming', 'Gaming café & arcade', '7994', { icon: 'Gamepad2', keywords: 'esports video games lan', terms: { orders: 'Sessions', order: 'session', customers: 'Players', customer: 'Player' } }),
  S('events', 'park', 'Amusement & water park', '7996', { icon: 'FerrisWheel', keywords: 'theme park zoo aquarium', terms: { customers: 'Visitors', customer: 'Visitor', stores: 'Parks' } }),
  S('events', 'museum', 'Museum & attraction', '7991', { icon: 'Landmark', keywords: 'gallery exhibition', terms: { customers: 'Visitors', customer: 'Visitor' } }),
  S('events', 'bowling', 'Bowling & recreation', '7933', { icon: 'CircleDot', keywords: 'billiards escape room trampoline', terms: { orders: 'Bookings', order: 'booking' } }),
  // Digital goods
  S('digital', 'apps', 'Apps & software', '5817', { icon: 'Download', keywords: 'saas licences tools', terms: { orders: 'Subscriptions', order: 'subscription' } }),
  S('digital', 'games', 'Games & in-game items', '5816', { icon: 'Gamepad2', keywords: 'game studio items', terms: { customers: 'Players', customer: 'Player' } }),
  S('digital', 'giftcards', 'Gift cards & vouchers', '5815', { icon: 'CreditCard', keywords: 'vouchers top ups' }),
  S('digital', 'media', 'Music, video & ebooks', '5815', { icon: 'Music', keywords: 'downloads streaming ebooks' }),
  S('digital', 'subscriptions', 'Memberships & subscriptions', '5968', { icon: 'Repeat', keywords: 'patreon newsletter membership', terms: { orders: 'Subscriptions', order: 'subscription', customers: 'Members', customer: 'Member' } }),
  S('digital', 'nft', 'NFTs & digital art', '5815', { icon: 'Hexagon', keywords: 'collectibles web3 art', terms: { customers: 'Collectors', customer: 'Collector' } }),
  S('digital', 'web3', 'Web3 & blockchain services', '7372', { icon: 'Cpu', keywords: 'crypto dapp dao nodes', terms: { orders: 'Invoices', order: 'invoice', customers: 'Clients', customer: 'Client', stores: 'Teams' } }),
  // Wholesale & B2B
  S('b2b', 'distributor', 'Distributor', '5099', { icon: 'Boxes', keywords: 'wholesale stockist' }),
  S('b2b', 'manufacturer', 'Manufacturer', '5199', { icon: 'Factory', keywords: 'factory production', terms: { stores: 'Factories' } }),
  S('b2b', 'supplier', 'Supplier', '5199', { icon: 'Package', keywords: 'vendor raw materials' }),
  S('b2b', 'trade', 'Import & export', '5099', { icon: 'Ship', keywords: 'trading exporter importer' }),
  S('b2b', 'produce', 'Farm produce', '5199', { icon: 'Wheat', keywords: 'farmer crops dairy fruits vegetables', terms: { stores: 'Farms' } }),
  S('b2b', 'agri', 'Seeds, fertiliser & farm supplies', '5261', { icon: 'Tractor', keywords: 'agriculture inputs equipment', terms: { stores: 'Shops' } }),
  S('b2b', 'office', 'Office & business supplies', '5111', { icon: 'Printer', keywords: 'stationery wholesale equipment' }),
  // Real estate
  S('property', 'rentals', 'Rentals & landlord', '6513', { icon: 'KeyRound', keywords: 'apartment house room rent' }),
  S('property', 'coworking', 'Co-working & offices', '6513', { icon: 'Building2', keywords: 'shared office desks', terms: { customers: 'Members', customer: 'Member', orders: 'Memberships', order: 'membership', stores: 'Spaces' } }),
  S('property', 'agent', 'Property agent', '6513', { icon: 'Home', keywords: 'realtor broker estate agent', terms: { orders: 'Invoices', order: 'invoice', customers: 'Clients', customer: 'Client', stores: 'Offices' } }),
  S('property', 'management', 'Property management', '6513', { icon: 'Building2', keywords: 'facility maintenance society' }),
  S('property', 'developer', 'Builder & developer', '1520', { icon: 'Shovel', keywords: 'construction projects', terms: { orders: 'Payments', order: 'payment', customers: 'Buyers', customer: 'Buyer', stores: 'Projects' } }),
  // Non-profit & community
  S('np', 'charity', 'Charity & NGO', '8398', { icon: 'HeartHandshake', keywords: 'non profit foundation relief' }),
  S('np', 'worship', 'Place of worship', '8661', { icon: 'Church', keywords: 'temple church mosque gurudwara religious', terms: { stores: 'Places' }, nameAsk: ['Name', 'St. Mary\'s Church'] }),
  S('np', 'fundraising', 'Fundraising & crowdfunding', '8398', { icon: 'HandHeart', keywords: 'campaign cause', terms: { stores: 'Campaigns' } }),
  S('np', 'community', 'Community group', '8641', { icon: 'Users', keywords: 'association society residents', terms: { orders: 'Payments', order: 'payment', customers: 'Members', customer: 'Member' } }),
  S('np', 'club', 'Club & association', '8699', { icon: 'Users2', keywords: 'membership union alumni', terms: { orders: 'Dues', order: 'due', customers: 'Members', customer: 'Member' } }),
]

/** Earlier category names → their sub-category (saved values keep working). */
export const LEGACY_CATEGORY: Record<string, string> = {
  'Retail store': 'shop.general', 'Grocery / Supermarket': 'shop.grocery', 'Restaurant / Café': 'food.restaurant', 'Online shop': 'shop.online',
  'Pharmacy': 'health.pharmacy', 'Salon / Beauty': 'beauty.salon', 'Clinic / Healthcare': 'health.clinic', 'Education / Tutoring': 'edu.tutoring',
  'Hotel / Stay': 'travel.hotel', 'Events / Tickets': 'events.tickets', 'Repair / Workshop': 'home.appliance', 'Transport / Delivery': 'transport.courier',
  'Services': 'prof.other', 'Freelancer': 'free.freelancer', 'Kiosk / Counter': 'shop.kiosk', 'Non-profit / Donations': 'np.charity',
  'Wholesale': 'b2b.distributor', 'Other': 'prof.other',
}

const SUB_BY_ID = new Map(SUB_CATEGORIES.map(s => [s.id, s]))
const MAIN_BY_ID = new Map(MAIN_CATEGORIES.map(m => [m.id, m]))
export const DEFAULT_SUB = 'shop.general'

/** A saved value (id, or an earlier name) → its sub-category, or null. */
export function subCategory(v: string | null | undefined): SubCategory | null {
  const k = (v ?? '').trim()
  if (!k) return null
  return SUB_BY_ID.get(k) ?? SUB_BY_ID.get(LEGACY_CATEGORY[k] ?? '') ?? null
}
export function mainCategory(v: string | null | undefined): MainCategory | null {
  const s = subCategory(v)
  if (s) return MAIN_BY_ID.get(s.main) ?? null
  return MAIN_BY_ID.get((v ?? '').trim() as MainCategoryId) ?? null
}
export const mainById = (id: MainCategoryId): MainCategory => MAIN_BY_ID.get(id)!
export const subsOf = (main: MainCategoryId): SubCategory[] => SUB_CATEGORIES.filter(s => s.main === main)

/** A saved value → its sub-category id ("Restaurant / Café" → "food.restaurant"); unknown → the default. */
export function toCategory(v: string | null | undefined): string {
  return subCategory(v)?.id ?? DEFAULT_SUB
}
/** "Dentist" (an earlier or unknown value shows as it is). */
export function categoryLabel(v: string | null | undefined): string {
  return subCategory(v)?.label ?? (v ?? '').trim()
}
/** "Health & wellness · Dentist". */
export function categoryPath(v: string | null | undefined): string {
  const s = subCategory(v)
  return s ? `${mainById(s.main).label} · ${s.label}` : (v ?? '').trim()
}

/** Merchant category code (ISO 18245) - the code card and payment networks use. */
export const businessMcc = (category: string | null | undefined): string => subCategory(category)?.mcc ?? '5999'

/** Search: label, main category and keywords; the best matches first. */
export function searchCategories(q: string): SubCategory[] {
  const n = q.trim().toLowerCase()
  if (!n) return []
  const words = n.split(/\s+/)
  const scored = SUB_CATEGORIES.map(s => {
    const label = s.label.toLowerCase(), main = mainById(s.main).label.toLowerCase(), kw = (s.keywords ?? '').toLowerCase()
    if (!words.every(w => label.includes(w) || main.includes(w) || kw.includes(w))) return null
    return { s, score: label.startsWith(n) ? 0 : label.includes(n) ? 1 : main.includes(n) ? 2 : 3 }
  }).filter((x): x is { s: SubCategory; score: number } => !!x)
  return scored.sort((a, b) => a.score - b.score || a.s.label.localeCompare(b.s.label)).map(x => x.s)
}

/** Sign-up asks the name in the category's own words: "Clinic name - e.g. Bright Smile Clinic". */
export function nameAskFor(category: string | null | undefined): { label: string; example: string } {
  const s = subCategory(category)
  const [label, example] = s?.nameAsk ?? (s ? mainById(s.main).nameAsk : ['Business name', 'Your business'])
  return { label, example }
}
/** A display name customers will see: 2-50 characters; letters, numbers,
 *  spaces and & ' . , - only (Paytm: "between 2-50 chars, no special char"). */
export function displayNameError(name: string): string | null {
  const n = name.trim()
  if (n.length < 2) return 'Use at least 2 characters'
  if (n.length > 50) return 'Keep it to 50 characters'
  if (!/^[\p{L}\p{N}][\p{L}\p{N} &'’.,-]*$/u.test(n)) return "Use letters, numbers, spaces and & ' . , - only"
  return null
}

const DEFAULT: BizTerms = T('Orders', 'order', 'Customers', 'Customer', 'Stores')
export function bizTerms(category: string | null | undefined): BizTerms {
  const s = subCategory(category)
  if (!s) return DEFAULT
  return { ...mainById(s.main).terms, ...s.terms }
}
/** What a payment to this business was for, on chat cards ("Visit", "Booking"). */
export function paidForOf(category: string | null | undefined): string | null {
  const m = mainCategory(category)
  return m ? m.paidFor : null
}

// The category of the store the Business tab works as (28 Nov: a category
// belongs to each store, like Paytm's shops) - BusinessPage sets it when the
// store changes. null until then: the category the business applied with.
let activeCategory: string | null = null
const categoryListeners = new Set<() => void>()
export function setActiveStoreCategory(category: string | null | undefined): void {
  const c = category?.trim() || null
  if (c === activeCategory) return
  activeCategory = c
  categoryListeners.forEach(l => l())
}
const subscribeCategory = (l: () => void) => { categoryListeners.add(l); return () => { categoryListeners.delete(l) } }
/** The category the Business tab works as (the store's, else the business's). */
export function useActiveCategory(): string | null {
  const applied = useMerchant().application?.businessType ?? null
  const store = useSyncExternalStore(subscribeCategory, () => activeCategory, () => null)
  return store ?? applied
}

/** The signed-in business's words: the selected store's category (a clinic
 *  branch says "Patients", a restaurant "Guests"), else the one it applied with. */
export function useBizTerms(): BizTerms {
  return bizTerms(useActiveCategory())
}

/** "invoice" → "Invoice" */
export const cap = (w: string) => w.charAt(0).toUpperCase() + w.slice(1)

/** The database's business_mcc(): ids and earlier names → MCC (generated from this list). */
export function businessMccSql(): string {
  const rows = [
    ...SUB_CATEGORIES.map(s => `('${s.id}', '${s.mcc}')`),
    ...Object.entries(LEGACY_CATEGORY).map(([k, v]) => `('${k.replace(/'/g, "''")}', '${SUB_BY_ID.get(v)!.mcc}')`),
  ]
  return `select coalesce((select m.mcc from (values ${rows.join(', ')}) as m(k, mcc) where m.k = trim(coalesce(p_category, ''))), '5999')`
}

/** Each kind in a few words, under its name in the picker ("Cakes, bread, pastry"). */
export const KIND_HINT: Record<string, string> = {
  'shop.grocery': 'Groceries, fruit, vegetables', 'shop.convenience': 'Mini mart, corner shop', 'shop.general': 'Everyday goods, department store',
  'shop.meat': 'Butcher, fish, poultry', 'shop.clothing': 'Apparel, boutique', 'shop.footwear': 'Shoes, sandals', 'shop.electronics': 'TVs, appliances, gadgets',
  'shop.phones': 'Phones, SIMs, chargers', 'shop.computers': 'PCs, laptops, accessories', 'shop.hardware': 'Tools, paint, building supplies',
  'shop.home': 'Furniture, decor, kitchen', 'shop.beauty': 'Make-up, skincare, perfume', 'shop.jewellery': 'Gold, silver, watches',
  'shop.books': 'Books, stationery, newspapers', 'shop.toys': 'Toys, games, baby goods', 'shop.sports': 'Sports gear, fitness, outdoor',
  'shop.florist': 'Flowers, plants, nursery', 'shop.pets': 'Pet food and supplies', 'shop.gifts': 'Gifts, cards, souvenirs',
  'shop.online': 'Website or social media shop', 'shop.stall': 'Street or market vendor', 'shop.kiosk': 'Booth or counter',
  'food.restaurant': 'Dine-in restaurant', 'food.cafe': 'Coffee and tea shop', 'food.bakery': 'Cakes, bread, pastry', 'food.fastfood': 'Burgers, pizza, takeaway',
  'food.juice': 'Juices, shakes, bubble tea', 'food.desserts': 'Ice cream, gelato, desserts', 'food.sweets': 'Sweets, chocolates, dry fruit',
  'food.truck': 'Street food, food cart', 'food.catering': 'Events, meal boxes', 'food.cloudkitchen': 'Delivery-only kitchen',
  'beauty.salon': 'Hair and beauty', 'beauty.barber': 'Haircuts, shaves', 'beauty.spa': 'Massage, wellness therapy', 'beauty.nails': 'Manicure, pedicure, lashes',
  'beauty.tattoo': 'Tattoo and piercing studio', 'beauty.tailor': 'Stitching, alterations', 'beauty.laundry': 'Wash, iron, dry cleaning',
  'health.clinic': 'Doctor, GP, specialist', 'health.dentist': 'Dental care', 'health.hospital': 'Hospital, medical centre', 'health.pharmacy': 'Medicines, chemist',
  'health.optician': 'Glasses, lenses', 'health.optometrist': 'Eye tests, eye care', 'health.physio': 'Physio, chiropractor, rehab', 'health.lab': 'Tests, scans, diagnostics',
  'health.homecare': 'Nursing, elder care', 'health.vet': 'Animal and pet care', 'health.gym': 'Gym, fitness centre', 'health.yoga': 'Yoga, pilates, meditation',
  'edu.tutoring': 'Tuition, exam prep', 'edu.school': 'Nursery to high school', 'edu.college': 'College, university', 'edu.language': 'Language courses',
  'edu.arts': 'Music, dance, art classes', 'edu.driving': 'Driving lessons', 'edu.online': 'Courses, bootcamps, webinars', 'edu.skills': 'Trade and vocational courses',
  'travel.hotel': 'Hotel, resort, motel', 'travel.guesthouse': 'Homestay, bed & breakfast', 'travel.hostel': 'Hostel, dorms', 'travel.rental': 'Villas, apartments',
  'travel.camping': 'Campsite, glamping', 'travel.agent': 'Tickets, visas, packages', 'travel.tours': 'Guided tours, activities',
  'transport.taxi': 'Taxi, cab, ride', 'transport.courier': 'Parcels, deliveries', 'transport.moving': 'Movers, freight, trucking', 'transport.bus': 'Bus, coach, shuttle',
  'transport.boat': 'Ferry, boat trips', 'transport.carrental': 'Cars, bikes, scooters for hire', 'transport.parking': 'Car park, garage',
  'vehicles.cardealer': 'New and used cars', 'vehicles.bikedealer': 'Motorbikes, scooters', 'vehicles.bicycle': 'Bikes, e-bikes, repairs', 'vehicles.garage': 'Mechanic, servicing',
  'vehicles.parts': 'Parts, batteries, accessories', 'vehicles.tyres': 'Tyres, wheel alignment', 'vehicles.carwash': 'Wash, polish, detailing', 'vehicles.ev': 'EV charging station',
  'vehicles.towing': 'Breakdown, recovery',
  'home.plumber': 'Pipes, leaks, heating', 'home.electrician': 'Wiring, repairs', 'home.carpenter': 'Woodwork, furniture repair', 'home.painter': 'Painting, decorating',
  'home.cleaning': 'Home and office cleaning', 'home.pest': 'Pest and termite control', 'home.appliance': 'AC, fridge, washing machine', 'home.devicerepair': 'Phones, laptops, screens',
  'home.builder': 'Building, renovation', 'home.garden': 'Garden, lawn, landscaping',
  'prof.software': 'Apps, websites, IT', 'prof.design': 'Graphic design, branding', 'prof.marketing': 'Ads, social media, PR', 'prof.consulting': 'Business advice',
  'prof.accounting': 'Bookkeeping, tax, audit', 'prof.legal': 'Lawyer, notary', 'prof.architect': 'Architecture, interiors', 'prof.photo': 'Photos, video, weddings',
  'prof.printing': 'Printing, copies, signs', 'prof.recruitment': 'Hiring, staffing agency', 'prof.other': 'Any other service',
  'free.freelancer': 'Independent work', 'free.creator': 'Videos, streams, posts', 'free.developer': 'Software, smart contracts', 'free.artist': 'Art, illustration, commissions',
  'free.musician': 'Live music, DJ', 'free.writer': 'Writing, editing, translation', 'free.coach': 'Coaching, personal training',
  'events.tickets': 'Events, conferences', 'events.cinema': 'Films, plays, shows', 'events.concerts': 'Live music, festivals', 'events.club': 'Courts, turf, sports clubs',
  'events.gaming': 'Esports, video games', 'events.park': 'Theme park, zoo, aquarium', 'events.museum': 'Galleries, exhibitions', 'events.bowling': 'Bowling, billiards, escape rooms',
  'digital.apps': 'Software, SaaS, licences', 'digital.games': 'Games, in-game items', 'digital.giftcards': 'Gift cards, vouchers', 'digital.media': 'Music, video, e-books',
  'digital.subscriptions': 'Memberships, newsletters', 'digital.nft': 'NFTs, digital collectibles', 'digital.web3': 'Crypto, dApps, DAOs',
  'b2b.distributor': 'Wholesale distribution', 'b2b.manufacturer': 'Factory, production', 'b2b.supplier': 'Supplies, raw materials', 'b2b.trade': 'Import and export',
  'b2b.produce': 'Crops, dairy, farm goods', 'b2b.agri': 'Seeds, fertiliser, equipment', 'b2b.office': 'Office and business supplies',
  'property.rentals': 'Apartments, houses, rooms', 'property.coworking': 'Desks, shared offices', 'property.agent': 'Buying, selling, renting', 'property.management': 'Maintenance, societies',
  'property.developer': 'Construction projects',
  'np.charity': 'Charity, foundation', 'np.worship': 'Temple, church, mosque', 'np.fundraising': 'Campaigns, causes', 'np.community': 'Residents, associations',
  'np.club': 'Clubs, unions, alumni',
}
