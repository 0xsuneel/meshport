// Product icons (19 Dec): type "Mango", get 🥭, the group Fruits and the
// unit kg. A built-in list (no network, no cost per product) of common
// items for every business model, with local names (aam → mango, chawal →
// rice, doodh → milk). The owner's own icon or group always wins.
//
// Each line: emoji | group | unit | names, comma-separated (first = English).
import type { ItemUnit } from '@/lib/businessItems'
import type { BusinessModel } from '@/lib/businessModels'

const LIST = `
🥭|Fruits|kg|mango,mangoes,aam,alphonso,kesar
🍌|Fruits|dozen|banana,bananas,kela
🍎|Fruits|kg|apple,apples,seb
🍊|Fruits|kg|orange,oranges,santra,mandarin,kinnow,tangerine
🍇|Fruits|kg|grapes,grape,angoor
🍉|Fruits|pc|watermelon,tarbooz
🍈|Fruits|pc|melon,muskmelon,kharbooja,cantaloupe
🍍|Fruits|pc|pineapple,ananas
🍓|Fruits|pack|strawberry,strawberries
🍒|Fruits|kg|cherry,cherries
🍑|Fruits|kg|peach,peaches,aadu
🍐|Fruits|kg|pear,pears,nashpati
🥝|Fruits|kg|kiwi
🫐|Fruits|pack|blueberry,blueberries,berries
🥥|Fruits|pc|coconut,nariyal,tender coconut
🍋|Fruits|kg|lemon,lemons,nimbu,lime
🥑|Fruits|pc|avocado
🍈|Fruits|kg|guava,amrood,papaya,papita,pomegranate,anar,chikoo,sapota,litchi,lychee,dates,khajoor,fig,anjeer
🥔|Vegetables|kg|potato,potatoes,aloo
🧅|Vegetables|kg|onion,onions,pyaz,pyaaz
🍅|Vegetables|kg|tomato,tomatoes,tamatar
🥕|Vegetables|kg|carrot,carrots,gajar
🥒|Vegetables|kg|cucumber,kheera,zucchini
🌶️|Vegetables|kg|chilli,chili,green chilli,mirchi,capsicum,bell pepper,shimla mirch
🧄|Vegetables|kg|garlic,lahsun
🫚|Vegetables|kg|ginger,adrak
🥦|Vegetables|kg|broccoli,cauliflower,gobi,phool gobi
🥬|Vegetables|kg|cabbage,patta gobi,lettuce,spinach,palak,methi,greens,coriander,dhania,mint,pudina
🍆|Vegetables|kg|brinjal,eggplant,baingan,aubergine
🌽|Vegetables|pc|corn,maize,bhutta,sweet corn
🫛|Vegetables|kg|peas,matar,beans,green beans,okra,bhindi,ladyfinger
🍄|Vegetables|pack|mushroom,mushrooms
🥬|Vegetables|kg|bottle gourd,lauki,pumpkin,kaddu,radish,mooli,beetroot,chukandar,sweet potato,shakarkandi
🥛|Dairy & eggs|l|milk,doodh,full cream milk,toned milk,skimmed milk
🧈|Dairy & eggs|pc|butter,makhan,ghee
🧀|Dairy & eggs|pack|cheese,paneer,cottage cheese,mozzarella
🥚|Dairy & eggs|dozen|egg,eggs,anda,ande
🍶|Dairy & eggs|pack|curd,dahi,yogurt,yoghurt,buttermilk,chaas,lassi,cream,malai
🍞|Bakery|pack|bread,brown bread,white bread,pav,bun,buns,loaf
🥐|Bakery|pc|croissant,puff,danish
🧁|Bakery|pc|cupcake,muffin
🎂|Bakery|pc|cake,birthday cake,pastry,cheesecake
🍪|Bakery|pack|cookie,cookies,biscuit,biscuits,rusk
🥯|Bakery|pc|bagel,donut,doughnut
🍚|Rice & grains|kg|rice,chawal,basmati,basmati rice,brown rice,poha,flattened rice
🌾|Rice & grains|kg|wheat,atta,flour,maida,sooji,semolina,rava,besan,gram flour,oats,dalia,millet,bajra,jowar,ragi,quinoa
🫘|Rice & grains|kg|dal,daal,lentils,toor dal,moong,masoor,chana,chickpeas,rajma,kidney beans,urad,beans
🍝|Rice & grains|pack|pasta,noodles,maggi,spaghetti,macaroni,vermicelli,seviyan
🧂|Spices|pack|salt,namak,sugar,cheeni,jaggery,gud,spices,masala,garam masala,turmeric,haldi,cumin,jeera,pepper,kali mirch,chilli powder,mirch powder,coriander powder,cardamom,elaichi,clove,laung,cinnamon,dalchini,mustard seeds,rai
🫒|Oils|l|oil,cooking oil,sunflower oil,mustard oil,sarson tel,olive oil,groundnut oil,coconut oil,refined oil,tel
🍯|Groceries|pc|honey,shahad,jam,ketchup,sauce,mayonnaise,pickle,achar,peanut butter,vinegar
🥜|Snacks|pack|peanuts,moongphali,nuts,almonds,badam,cashew,kaju,pistachio,pista,walnut,akhrot,raisins,kishmish,dry fruits
🍿|Snacks|pack|chips,crisps,namkeen,popcorn,bhujia,nachos,wafers,snacks
🍫|Snacks|pc|chocolate,chocolates,candy,toffee,sweets,mithai,ladoo,barfi,gulab jamun,rasgulla
🍬|Snacks|pack|chewing gum,gum,mints,lollipop
☕|Drinks|pack|coffee,instant coffee,ground coffee,coffee beans
🍵|Drinks|pack|tea,chai patti,tea leaves,green tea,tea bags
🥤|Drinks|pc|soft drink,cola,coke,pepsi,soda,sprite,fanta,cold drink,energy drink
🧃|Drinks|pc|juice,fruit juice,mango juice,orange juice,frooti,maaza
💧|Drinks|pc|water,mineral water,water bottle,bottled water,pani
🍗|Meat & fish|kg|chicken,murga,murgh,chicken breast,wings
🥩|Meat & fish|kg|mutton,lamb,goat,beef,meat,gosht,keema,mince
🐟|Meat & fish|kg|fish,machli,salmon,tuna,pomfret,rohu,surmai
🦐|Meat & fish|kg|prawns,shrimp,jhinga,crab
🥓|Meat & fish|pack|sausage,salami,bacon,ham
🧼|Household|pc|soap,bath soap,detergent,washing powder,surf,dishwash,vim,cleaner,phenyl,floor cleaner,bleach
🧻|Household|pack|tissue,toilet paper,napkins,paper towel
🗑️|Household|pack|garbage bags,trash bags,bin bags
🧽|Household|pc|sponge,scrubber,mop,broom,jhadu
💡|Household|pc|bulb,led bulb,tube light,battery,batteries,torch,candle,matchbox,match box
🧴|Personal care|pc|shampoo,conditioner,lotion,cream,face wash,body wash,moisturiser,moisturizer,sunscreen,hair oil
🪥|Personal care|pc|toothbrush,toothpaste,colgate,mouthwash,floss
🪒|Personal care|pc|razor,shaving cream,blade,trimmer
💄|Personal care|pc|lipstick,makeup,kajal,eyeliner,nail polish,perfume,deodorant,deo,talc,powder
🩹|Personal care|pack|sanitary pads,pads,tampons,diapers,wipes,band aid,bandage,plaster,cotton
💊|Medicines|strip|tablet,tablets,medicine,paracetamol,crocin,dolo,ibuprofen,antibiotic,capsule,capsules,vitamin,vitamins,painkiller,antacid
🧪|Medicines|pc|syrup,cough syrup,drops,eye drops,ointment,gel,inhaler,injection
🌡️|Medicines|pc|thermometer,bp monitor,glucometer,mask,masks,sanitizer,sanitiser,gloves
👶|Baby|pack|baby food,formula,cerelac,baby oil,baby powder,baby soap
🐾|Pet|pack|dog food,cat food,pet food,pedigree,whiskas,cat litter
✏️|Stationery|pc|pen,pens,pencil,pencils,eraser,sharpener,marker,highlighter,crayons
📓|Stationery|pc|notebook,copy,register,diary,paper,a4 paper,file,folder,envelope,glue,tape,stapler
📚|Books|pc|book,books,novel,textbook,magazine,newspaper,comic
📱|Electronics|pc|phone,mobile,smartphone,iphone,samsung,phone case,cover,screen guard,tempered glass
🔌|Electronics|pc|charger,cable,usb cable,adapter,power bank,extension board,plug
🎧|Electronics|pc|earphones,headphones,earbuds,airpods,speaker,bluetooth speaker
💻|Electronics|pc|laptop,computer,keyboard,mouse,monitor,pendrive,pen drive,memory card,sd card,hard disk,router
📺|Electronics|pc|tv,television,led tv,remote,set top box
⌚|Electronics|pc|watch,smart watch,smartwatch,clock
👕|Clothing|pc|shirt,t-shirt,tshirt,tee,top,kurta,kurti,blouse,polo
👖|Clothing|pc|jeans,trousers,pants,shorts,leggings,pyjama,track pants
👗|Clothing|pc|dress,saree,sari,lehenga,skirt,gown,salwar,suit
🧥|Clothing|pc|jacket,coat,sweater,hoodie,sweatshirt,shawl,blazer
🧦|Clothing|pair|socks,underwear,vest,bra,innerwear,cap,hat,scarf,dupatta,gloves
👟|Footwear|pair|shoes,shoe,sneakers,sports shoes,running shoes
👡|Footwear|pair|sandals,slippers,chappal,flip flops,heels,boots,loafers
💍|Jewellery|pc|ring,necklace,earrings,bangles,chain,bracelet,pendant,jewellery,jewelry
👜|Bags|pc|bag,handbag,backpack,wallet,purse,suitcase,trolley bag
🔨|Hardware|pc|hammer,screwdriver,spanner,wrench,pliers,drill,saw,tools,tool kit
🔩|Hardware|pack|screws,nails,bolts,nuts and bolts,hinges,lock,padlock,key
🎨|Hardware|l|paint,primer,putty,brush,paint brush,roller
🚰|Hardware|pc|pipe,tap,faucet,pvc pipe,fittings,valve,shower,wire,switch,mcb,cement,sand,bricks,tiles
🧸|Toys|pc|toy,toys,teddy,doll,puzzle,lego,ball,car toy,board game,cards
⚽|Sports|pc|football,cricket bat,bat,racket,shuttlecock,tennis ball,gym gloves,yoga mat,dumbbell,skipping rope
🌹|Flowers|pc|rose,roses,flowers,bouquet,lily,tulip,marigold,genda,garland,mala
🪴|Flowers|pc|plant,plants,pot,succulent,seeds,fertiliser,fertilizer,soil
🎁|Gifts|pc|gift,gift box,gift card,greeting card,wrapping paper
🛞|Vehicle parts|pc|tyre,tire,tube,rim,alloy wheel
🛢️|Vehicle parts|l|engine oil,lubricant,coolant,brake oil
🔋|Vehicle parts|pc|car battery,spark plug,brake pad,brake pads,headlight,wiper,air filter,oil filter,clutch plate,chain set
🚲|Vehicles|pc|bicycle,cycle,bike,scooter,helmet
🚗|Vehicles|pc|car,used car,new car,suv,sedan
☕|Hot drinks|cup|cappuccino,latte,espresso,americano,mocha,flat white,cold coffee,filter coffee,kaapi
🫖|Hot drinks|cup|masala chai,chai,ginger tea,lemon tea,hot chocolate,kadak chai,cutting chai
🧋|Cold drinks|glass|milkshake,shake,smoothie,iced tea,lemonade,nimbu pani,mojito,cold brew,frappe,bubble tea,boba,falooda
🍳|Breakfast|plate|omelette,egg sandwich,pancake,pancakes,waffle,toast,french toast,poha plate,upma,paratha,aloo paratha,idli,dosa,masala dosa,vada,uttapam
🥪|Snacks & starters|plate|sandwich,club sandwich,wrap,roll,kathi roll,frankie,samosa,kachori,pakora,bhaji,spring roll,momos,dumplings,fries,french fries,nachos plate,pav bhaji,vada pav,chaat,pani puri,golgappa
🍔|Burgers & pizza|pc|burger,cheeseburger,veg burger,chicken burger,hot dog
🍕|Burgers & pizza|pc|pizza,margherita,pepperoni,garlic bread
🍛|Mains|plate|curry,thali,meal,combo,dal makhani,paneer butter masala,butter chicken,chicken curry,chole,chole bhature,rajma chawal,kadai paneer,korma,stew
🍚|Rice dishes|plate|biryani,chicken biryani,veg biryani,mutton biryani,pulao,fried rice,jeera rice,khichdi
🫓|Breads|pc|roti,chapati,naan,butter naan,garlic naan,kulcha,puri,bhatura,tandoori roti
🍜|Mains|bowl|soup,ramen,noodle soup,hakka noodles,chowmein,manchurian,pasta plate,salad
🍢|Mains|plate|kebab,tikka,chicken tikka,paneer tikka,tandoori chicken,shawarma,grill,bbq
🍨|Desserts|pc|ice cream,gelato,sundae,kulfi,brownie,pudding,kheer,halwa,gajar halwa,custard,mousse
✂️|Hair|service|haircut,hair cut,cut,trim,kids haircut,hair styling,blow dry,blowout
💈|Hair|service|beard,beard trim,shave,shaving,beard styling
🎨|Hair|service|hair colour,hair color,highlights,balayage,colour,root touch up,henna,mehendi
💆|Skin|service|facial,clean up,cleanup,threading,waxing,eyebrows,bleach,de-tan,detan,peel
💅|Nails|service|manicure,pedicure,nail art,gel nails,acrylic nails,nail extension,lashes,eyelash extension
💆|Massage|service|massage,head massage,body massage,spa,aromatherapy,deep tissue,foot massage,reflexology
💄|Makeup|service|makeup,bridal makeup,party makeup,saree draping
🖊️|Tattoo|service|tattoo,piercing,ear piercing,nose piercing
🦷|Dental|service|teeth cleaning,cleaning,scaling,filling,root canal,rct,extraction,braces,whitening,dental checkup,crown,implant
🩺|Medical|service|consultation,checkup,check up,doctor visit,follow up,follow-up,visit,opd,teleconsultation,dressing
🔬|Tests|service|blood test,cbc,sugar test,thyroid,lipid profile,x-ray,xray,scan,ultrasound,mri,ct scan,ecg,urine test
👓|Eye care|service|eye test,eye checkup,lens fitting,contact lenses,frames,spectacles,glasses
🦴|Therapy|service|physiotherapy,physio,session,therapy,rehab,chiropractic,counselling,counseling
🐶|Vet|service|vet visit,vaccination,vaccine,deworming,pet grooming,grooming,neutering
🏋️|Fitness|month|gym,membership,monthly membership,personal training,pt session,yoga class,yoga,pilates,zumba,crossfit
🔧|Car service|service|car service,oil change,general service,wheel alignment,balancing,ac service,denting,painting job,puncture
🚿|Car service|service|car wash,bike wash,detailing,polish,interior cleaning,ceramic coating
🔧|Repairs|service|repair,fixing,plumbing,plumber,leak,electrician,wiring,carpentry,carpenter,ac repair,fridge repair,washing machine repair,phone repair,screen replacement,laptop repair
🧹|Cleaning|service|house cleaning,deep cleaning,home cleaning,sofa cleaning,carpet cleaning,bathroom cleaning,pest control,termite
👔|Laundry|pc|wash,wash and fold,ironing,press,dry clean,dry cleaning,laundry,stitching,alteration,tailoring,blouse stitching
📚|Lessons|month|tuition,coaching,class,classes,lesson,lessons,course,fees,monthly fee,school fee,exam fee,admission,driving lesson,music class,dance class,art class
🎨|Design|service|logo,logo design,branding,design,poster,flyer,banner,brochure,website design,ui design,illustration
💻|Tech|service|website,web development,app,app development,hosting,domain,seo,software,maintenance,it support
📈|Marketing|service|social media,ads,marketing,campaign,content,video editing,reel,copywriting
🤝|Consulting|hour|consulting,consultation hour,hour,hourly,advice,audit,tax filing,gst filing,accounting,bookkeeping,legal,contract,notary
📷|Photos|service|photoshoot,photo shoot,photography,wedding shoot,videography,passport photo,prints,printing
🛏️|Rooms|night|room,deluxe room,standard room,suite,double room,single room,dorm,bed,night,stay,cottage,villa,tent,camping
🎟️|Tickets|ticket|ticket,tickets,entry,pass,vip,gold pass,admission ticket,show,movie,concert,event,match
🚕|Transport|trip|ride,trip,taxi,cab,airport drop,airport pickup,delivery,courier,parcel,shipping,moving,bus ticket,seat
🅿️|Parking|hour|parking,hourly parking,day parking,monthly parking
🏠|Rent|month|rent,monthly rent,house rent,shop rent,office rent,maintenance charge,desk,coworking,hot desk
❤️|Donations|pc|donation,donate,charity,zakat,offering,sponsorship,membership fee,dues
`.trim()

type Entry = { icon: string; group: string; unit: string; names: string[] }
const ENTRIES: Entry[] = LIST.split('\n').map(l => {
  const [icon, group, unit, names] = l.split('|')
  return { icon, group, unit, names: names.split(',').map(n => n.trim().toLowerCase()).filter(Boolean) }
})
const BY_NAME = new Map<string, Entry>()
for (const e of ENTRIES) for (const n of e.names) if (!BY_NAME.has(n)) BY_NAME.set(n, e)

/** Units the catalogue can store (others, like "service", mean a piece). */
const STORE_UNITS = new Set<ItemUnit>(['pc', 'kg', 'g', 'l', 'ml', 'dozen', 'pack', 'box', 'm'])

export type ProductGuess = { icon: string; group: string; unit: ItemUnit }

/** "Alphonso Mangoes 1 kg" → words without numbers, sizes and plurals. */
const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}\s-]/gu, ' ')
  .replace(/\b\d+(\.\d+)?\s*(kg|g|gm|gms|l|ltr|litre|liter|ml|pcs?|pack|dozen|x)?\b/g, ' ').replace(/\s+/g, ' ').trim()
const singular = (w: string) => w.length > 3 && w.endsWith('es') && BY_NAME.has(w.slice(0, -2)) ? w.slice(0, -2) : w.length > 3 && w.endsWith('s') ? w.slice(0, -1) : w

function lookup(name: string): Entry | null {
  const n = norm(name)
  if (!n) return null
  const hit = BY_NAME.get(n) ?? BY_NAME.get(singular(n))
  if (hit) return hit
  const words = n.split(' ')
  // The longest run of words first ("butter chicken" before "butter"), from the end ("Fresh Alphonso Mango").
  for (let len = Math.min(3, words.length); len >= 1; len--) {
    for (let i = words.length - len; i >= 0; i--) {
      const phrase = words.slice(i, i + len).join(' ')
      const e = BY_NAME.get(phrase) ?? (len === 1 ? BY_NAME.get(singular(phrase)) : undefined)
      if (e) return e
    }
  }
  return null
}

/** The icon, group and unit for a product name; null when nothing matches. */
export function guessProduct(name: string): ProductGuess | null {
  const e = lookup(name)
  if (!e) return null
  return { icon: e.icon, group: e.group, unit: STORE_UNITS.has(e.unit as ItemUnit) ? e.unit as ItemUnit : 'pc' }
}

/** Every icon in the list's groups, for the "pick another" row (the guess first). */
export function iconChoices(name: string, model: BusinessModel): string[] {
  const g = guessProduct(name)
  const same = g ? ENTRIES.filter(e => e.group === g.group).map(e => e.icon) : []
  return [...new Set([...(g ? [g.icon] : []), ...same, ...MODEL_ICONS[model]])].slice(0, 10)
}

/** A model's own icons (a fallback and the picker's extras). */
export const MODEL_ICONS: Record<BusinessModel, string[]> = {
  shop: ['🛒', '📦', '🛍️', '🏷️', '🧺'],
  food: ['🍽️', '☕', '🥤', '🍰', '🥗'],
  appointments: ['✂️', '💆', '🩺', '🔧', '⭐'],
  invoices: ['🧾', '💼', '🎨', '💻', '⏱️'],
  bookings: ['🛏️', '🎟️', '🚕', '📅', '🏨'],
  recurring: ['🔁', '📚', '🏠', '🏋️', '❤️'],
}

/** Local names a search should also match ("aam" finds Mango): the item's list names. */
export function searchNames(name: string): string[] {
  const e = lookup(name)
  return e ? e.names : []
}

/** Does this product match a search? Name, group, barcode or a local name. */
export function matchesProduct(item: { name: string; group?: string | null; barcode?: string | null }, q: string): boolean {
  const t = q.trim().toLowerCase()
  if (!t) return true
  if (item.name.toLowerCase().includes(t) || (item.group ?? '').toLowerCase().includes(t) || (item.barcode ?? '') === t) return true
  return searchNames(item.name).some(n => n.includes(t))
}

/** The icon to show: the owner's, else the guess, else null (the first letter). */
export const iconOf = (item: { name: string; icon?: string | null }) => item.icon || guessProduct(item.name)?.icon || null
/** The group to file it under: the owner's, else the guess, else "Other". */
export const groupOf = (item: { name: string; group?: string | null }) => item.group || guessProduct(item.name)?.group || 'Other'
