// Built-in knowledge: categories and common things people buy.
// The app starts from this list and then learns your own words on top of it.

import { tr, SQ, getLang } from './i18n.js';

export const CATEGORIES = {
  groceries: { name: 'Groceries', icon: '🛒' },
  pets: { name: 'Pets', icon: '🐾' },
  care: { name: 'Personal care', icon: '💈' },
  transport: { name: 'Transport', icon: '🚗' },
  eating: { name: 'Eating out', icon: '🍽️' },
  coffee: { name: 'Coffee & snacks', icon: '☕' },
  home: { name: 'Home', icon: '🏠' },
  bills: { name: 'Bills', icon: '💡' },
  health: { name: 'Health', icon: '💊' },
  shopping: { name: 'Shopping', icon: '🛍️' },
  fun: { name: 'Fun', icon: '🎬' },
  subs: { name: 'Subscriptions', icon: '🔁' },
  kids: { name: 'Baby & kids', icon: '🧸' },
  gifts: { name: 'Gifts', icon: '🎁' },
  habits: { name: 'Habits', icon: '🚬' },
  income: { name: 'Income', icon: '💰' },
  other: { name: 'Other', icon: '📦' },
};

// Category names follow the app language.
for (const v of Object.values(CATEGORIES)) {
  const en = v.name;
  Object.defineProperty(v, 'name', { get: () => tr(en), enumerable: true });
}

// name, category, aliases (words people might type, in English, Albanian and Hungarian)
const RAW = [
  ['Cat sand', 'pets', 'sand, litter, cat litter, kitty litter, cat sand, sabbia, rere, rërë, rere mace, rërë mace, rëra e maces, macskaalom, alom, macska alom'],
  ['Cat food', 'pets', 'cat food, whiskas, felix, kibble, cat, ushqim mace, ushqim per mace, macskaeledel, macskatáp, macskakaja'],
  ['Dog food', 'pets', 'dog food, dog, ushqim qeni, kutyatáp, kutyaeledel'],
  ['Vet', 'pets', 'vet, veterinarian, veterinario, veteriner, állatorvos'],
  ['Barber', 'care', 'barber, haircut, hair, hairdresser, salon, cut, berber, parrucchiere, berber, floktar, flokët, qethje, parukeri, fodrász, borbély, hajvágás'],
  ['Toiletries', 'care', 'shampoo, toothpaste, soap, deodorant, razor, toiletries, shampo, paste dhembesh, sapun, sampon, fogkrém, szappan, dezodor, drogéria, dm, rossmann'],
  ['Groceries', 'groceries', 'groceries, grocery, supermarket, market, food, lidl, aldi, spar, conad, carrefour, tesco, kaufland, coop, eurospin, rewe, edeka, ushqime, market, supermarket, pazar, big market, neptun, élelmiszer, bevásárlás, közért, penny, auchan, cba, abc'],
  ['Bread', 'groceries', 'bread, bakery, pane, buke, buke, bukë, furre, furrë, kenyér, pékség, pékáru, kifli'],
  ['Milk', 'groceries', 'milk, qumësht, qumesht, qumshti, qumështi, tej'],
  ['Cheese', 'groceries', 'cheese, djathë, djathe, djathi, gjizë, gjize, sajt, túró'],
  ['Eggs', 'groceries', 'eggs, egg, vezë, veze, vezët, vezet, tojás, tojas'],
  ['Sugar', 'groceries', 'sugar, sheqer, sheqeri, cukor'],
  ['Meat', 'groceries', 'meat, mish, mishi, mish pule, pulë, pule, hus, csirke, sertés, marha'],
  ['Fruit and vegetables', 'groceries', 'fruit, vegetables, veg, fruta, perime, zarzavate, domate, patate, molla, banane, gyümölcs, zöldség'],
  ['Water', 'groceries', 'water bottles, bottled water, water pack, ujë, uje, shishe uji, ásványvíz, víz'],
  ['Coffee', 'coffee', 'coffee, cafe, espresso, cappuccino, latte, kafe, caffe, kafe, kafja, bar kafe, makiato, espreso, kávé, kávézó, presszó'],
  ['Snacks', 'coffee', 'snack, snacks, chips, chocolate, sweets, çokollatë, cokollate, ëmbëlsira, nasi, csoki, csokoládé, édesség'],
  ['Fuel', 'transport', 'fuel, gas, petrol, diesel, benzina, nafta, gasoline, naftë, nafte, benzinë, karburant, gaz, benzin, tankolás, gázolaj, üzemanyag, mol, shell, omv'],
  ['Car wash', 'transport', 'car wash, carwash, wash, lavazh, larje makine, autómosó, autómosás'],
  ['Parking', 'transport', 'parking, park, parkim, parking, parkolás'],
  ['Public transport', 'transport', 'bus, train, metro, tram, ticket, subway, autobus, furgon, bilete, bkv, bkk, bérlet, jegy, busz, villamos, metró, vonat, máv'],
  ['Taxi', 'transport', 'taxi, uber, bolt, cab, taksi, főtaxi'],
  ['Car service', 'transport', 'mechanic, car service, oil change, tyres, tires, servis, mekanik, goma, szerviz, autószerelő, olajcsere, gumicsere'],
  ['Restaurant', 'eating', 'restaurant, dinner, lunch, eat out, ristorante, restorant, darke, darkë, drekë, dreke, étterem, ebéd, vacsora'],
  ['Fast food', 'eating', 'pizza, burger, kebab, mcdonalds, kfc, takeaway, delivery, fast food, sufllaqe, byrek, pica, hamburger, gyorsétterem, gyros, lángos, kiszállítás, wolt, foodora'],
  ['Rent', 'home', 'rent, qira, affitto, qera, albérlet, lakbér, bérleti díj'],
  ['Electricity', 'bills', 'electricity, electric, power, light bill, energy, drita, drita, energji, oshee, korrent, villany, áram, villanyszámla, mvm'],
  ['Water bill', 'bills', 'water bill, fatura e ujit, ujesjellesi, vízszámla, vízdíj'],
  ['Internet', 'bills', 'internet, wifi, broadband, fiber, interneti, digi, telekom, vezetékes net'],
  ['Phone', 'bills', 'phone, mobile, top up, topup, recharge, sim, phone bill, telefon, rimbushje, vodafone, one, telefon, mobil, feltöltés, yettel, telefonszámla'],
  ['Gym', 'health', 'gym, fitness, palestra, palester, palestër, edzőterem, konditerem, edzés'],
  ['Pharmacy', 'health', 'pharmacy, medicine, meds, farmacia, pills, farmaci, ilaçe, ilace, barna, gyógyszertár, patika, gyógyszer'],
  ['Doctor', 'health', 'doctor, clinic, checkup, doktor, mjek, vizite, orvos, rendelő, háziorvos'],
  ['Dentist', 'health', 'dentist, teeth, dentist, dhëmbë, fogorvos'],
  ['Cigarettes', 'habits', 'cigarettes, cigs, tobacco, smokes, cigarette, iqos, vape, cigare, duhan, cigaretta, cigi, dohány, trafik, dohánybolt'],
  ['Drinks', 'habits', 'beer, wine, drinks, bar, alcohol, birrë, birre, verë, vere, raki, pije, sör, bor, pálinka, ital, kocsma'],
  ['Cleaning supplies', 'home', 'detergent, cleaning, laundry detergent, dish soap, cleaning supplies, detergjent, pastrim, tisztítószer, mosószer, mosogatószer'],
  ['Laundry', 'home', 'laundry, laundromat, dry cleaning, mosoda, tisztító'],
  ['Home stuff', 'home', 'ikea, furniture, home, kitchen, bútor, háztartás, konyha'],
  ['Clothes', 'shopping', 'clothes, shoes, shirt, jeans, jacket, zara, h&m, rroba, këpucë, kepuce, veshje, ruha, cipő, ing, farmer, kabát'],
  ['Electronics', 'shopping', 'electronics, charger, cable, headphones, elektronika, töltő, kábel, fülhallgató'],
  ['Online shopping', 'shopping', 'amazon, temu, shein, aliexpress, online, emag'],
  ['Netflix', 'subs', 'netflix'],
  ['Spotify', 'subs', 'spotify, music'],
  ['Cinema', 'fun', 'cinema, movie, movies, film, mozi'],
  ['Gift', 'gifts', 'gift, present, birthday, dhuratë, dhurate, ditëlindje, ajándék, születésnap'],
  ['Salary', 'income', 'salary, pay, paycheck, wage, rroga, pagë, page, paga, rrogë, payroll, fizetés, munkabér, bér'],
];

export const DICTIONARY = RAW.map(([name, cat, aliases]) => ({
  name,
  cat,
  aliases: aliases.split(',').map((s) => s.trim()).filter(Boolean),
}));

// Names the app itself gave (accounts, categories, built-in things) follow the app language
// when shown, even if the wallet was started in the other language. Your own names stay as typed.
// Only the screen changes: what is stored is left as it is.
let builtinEN = null, builtinSQ = null;
const low = (x) => String(x || '').trim().toLowerCase();
export function shownName(name) {
  if (!name) return name || '';
  if (!builtinEN) {
    const en = [...RAW.map((r) => r[0]),
      'Groceries', 'Pets', 'Personal care', 'Transport', 'Eating out', 'Coffee & snacks', 'Home', 'Bills', 'Health', 'Shopping', 'Fun', 'Subscriptions', 'Baby & kids', 'Gifts', 'Habits', 'Income', 'Other',
      'Cash', 'Card', 'Bank', 'Savings', 'Kupon', 'Something'];
    builtinEN = new Map(en.filter((e) => SQ[e]).map((e) => [low(e), e]));
    builtinSQ = new Map([...builtinEN.values()].map((e) => [low(SQ[e]), e]));
  }
  const k = low(name);
  const en = builtinEN.get(k) || builtinSQ.get(k);
  if (!en) return name;
  return getLang() === 'sq' ? SQ[en] : en;
}
