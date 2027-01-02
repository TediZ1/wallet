// The kupon brain: understands an Albanian "kupon tatimor" (fiscal receipt) and splits it
// into categories. Everything runs on your phone; nothing is sent anywhere.
//
// How it reads a kupon:
// 1. The QR code printed on every kupon tatimor holds the exact total, the date and the
//    shop's NIPT, so when the QR is readable those three are never guessed.
// 2. The text (read by the scanner) gives the shop name and the item lines.
// 3. Each item is given a category: first from what you taught it before, then from a list
//    of common products (Albanian, English and Hungarian), then from your own items, and
//    last from the kind of shop (a bar, a pharmacy, a supermarket...).
// 4. When you save, every change you made is remembered for next time.
import { norm, suggest } from './brain.js';
import { parseReceipt, fixNumbers } from './receipt.js';
import { readFuel } from './fuel.js';
import { readQty } from './amounts.js';

// ---------- QR code ----------
// e.g. https://efiskalizimi-app.tatime.gov.al/invoice-check/#/verify?iic=…&tin=L12345678A&crtd=2026-12-03T10:20:30+01:00&ord=12&bu=…&cr=…&sw=…&prc=1250.00
export function parseFiscalQR(raw) {
  if (!raw || !/iic=|tatime/i.test(raw)) return null;
  const q = raw.slice(raw.indexOf('?') + 1);
  const p = {};
  for (const kv of q.split('&')) {
    const i = kv.indexOf('=');
    if (i > 0) { try { p[kv.slice(0, i).toLowerCase()] = decodeURIComponent(kv.slice(i + 1).replace(/\+(?=\d{2}:\d{2}$)/, '%2B')); } catch { p[kv.slice(0, i).toLowerCase()] = kv.slice(i + 1); } }
  }
  const total = p.prc != null ? parseFloat(String(p.prc).replace(',', '.')) : null;
  let date = null;
  if (p.crtd) {
    const t = Date.parse(p.crtd.replace(' ', '+'));
    if (!isNaN(t)) date = t;
  }
  if (!p.iic && total == null) return null;
  return { iic: p.iic || null, nipt: p.tin || null, date, total: Number.isFinite(total) ? total : null, ord: p.ord || null, raw };
}

// ---------- Product words ----------
// Word starts, without accents. A receipt word matches when it starts with one of these
// (receipts shorten words, e.g. "QUMESHT" or "QUM.").
const WORDS = {
  groceries: 'ajthiza selita qafshtama rugove tepelena glina lajthiza san benedetto fshatce oriz scotti divella barilla ola cirio mutti teuta ponti parmareggio formaggini aceto hurme medjool sode qumesht qumsht djath gjiz kos jogurt salc ajk gjalp margarin vaj ulli buk bagel miell oriz makaron spaget sheqer kripe veze vez mish pule pulë fileto vic derr qengj sallam proshut suxhuk mortadel wurst peshk ton sardel domat kastravec patate qepe hudher spec sallat marul karot lakra spinaq kungull molle mollë dardh banan portokall mandarin limon rrush kiwi shalqi pjeshk qershi fruta perime fasule thjerr misr uje uje leng lengje juice coca cola fanta sprite pepsi schweppes ivi lajthi bajame arra mjalt reçel recel kafe lavazza nescafe caj ketchup majonez mustard uthull erza piper ushqim food milk cheese butter yogurt bread rice pasta sugar salt oil chicken meat beef pork fish tomato potato onion garlic apple banana orange lemon fruit veg water egg flour tej sajt tojas kenyer rizs teszta cukor olaj csirke hus hal paradicsom burgonya krumpli hagyma alma banan gyumolcs zoldseg viz udito joghurt kifli zsemle tejfol turo felvagott',
  coffee: 'mister tom kimbo lavazza capsul kapsul nespresso nutella raffaello kinder ferrero bueno knoppers leibniz lorenz bake rolls crax eti campiello balocco midi gocciole bastoncini profiterol zupe zup ekmek sfoliat trilece cokollat çokollat biskot cips chips kroasan croissant pastic embelsir ëmbëlsir akullore gelato snickers mars twix kinder milka oreo bounty waffer wafer kek tort sweet candy snack choc csoki edesseg espres makiato macchiato kapuc cappuc latte americano frappe caffe',
  eating: 'pica pizza byrek burek sufllaq gyros hamburg burger sandwi sanduic tost panin kebab qofte gatim pjat menu porcion petull lunch dinner restoran',
  habits: 'birr birra vere verë raki uisk whisk vodk xhin gin rum liker cigar duhan marlboro winston camel chesterfield rothmans iqos heets terea peroni heineken korca stella amstel beer wine sor bor palinka cigaretta dohany',
  care: 'milmil everyday fazzoletti shampo sapun paste furc deodor parfum krem kozmet pelen pampers brisk gillette nivea dove colgate signal vaselin makeup rimel shampoo soap toothpaste razor sampon fogkrem szappan dezodor',
  home: 'svelto semana ammorbident amorbident perwoll domol alouette topa cuki carta forno alumin foil garb shporte basket qirinj detergj zbardh ace ariel persil fairy dixan omo letr higjen pecet qese thes llamb bateri sfung shtupe furce wc domestos cleaner tissue napkin bag mososzer mosogato',
  health: 'radiograf eko analiz vizit nacl fresenius ilac ilaç paracet ibupro vitamin aspirin tablet sirop pomad antibiot medic farmac gyogyszer',
  transport: 'fuelsave u power upower naft benzin karburant diesel dizel eurodiesel lpg lavazh parking parkim bilet',
  pets: 'whiskas felix pedigree friskies purina rere mace qen kafsh macskaeledel kutya catsan oasy vitakraft winston litter',
  kids: 'babydream bebe baby pampers pelen windeln huggies plasmon mustela chicco abena bies cuco alete hipp aptamil humana lodra lodër loder toy trickel tricikl paw patrol kinderzahn erste zahne waterwipes wipes',
  gifts: 'peme bredh zbukurim babagjysh krishtlindj christmas dhurat gift',
  bills: 'arketim rimbushje',
  shopping: 'kepuce femrash shapka cante çante umbrella automatikschirm bluz pantallon kepuc këpuc xhinse fustan xhaket bize corap çorap rroba veshj shirt jeans shoes sock karikues kabllo kufje',
};
const WORD_LIST = Object.entries(WORDS).flatMap(([cat, s]) => s.split(/\s+/).filter(Boolean).map((w) => [norm(w), cat]));

// The kind of shop, from its name. Used for lines the brain can't place.
const SHOPS = [
  [/(super ?market|minimarket|market|marketi|spar|conad|carrefour|big market|eco market|euromax|lidl|aldi|tesco|penny|auchan|kaufland|coop|ushqimor|dyqan|fruta|perime|mishtore|kasap)/, 'groceries'],
  [/(\bbar\b|kafe|cafe|caffe|coffee|pastic|embelsir|akullore|gelat|furr|bakery|kavez|presszo|cukraszda)/, 'coffee'],
  [/(restoran|restaurant|pizzeri|piceri|fast food|sufllaq|grill|zgara|taverna|bistro|etterem|gyors)/, 'eating'],
  [/(rossmann|drogeri|\bdm\b)/, 'care'],
  [/(one albania|vodafone|telekom|\bone\b|oshee|ukt|ujesjelles|digitalb|tring|abcom)/, 'bills'],
  [/(parking|parkim)/, 'transport'],
  [/(tuttocapsule|capsule)/, 'coffee'],
  [/(jysk|sinsay|pepco)/, 'home'],
  [/(lc waikiki|hysa group|ring center|zara|bershka|terranova)/, 'shopping'],
  [/(medical|mjek|klinik|poliklinik|spital|laborator)/, 'health'],
  [/(lifemed|pet ?shop)/, 'pets'],
  [/(farmaci|pharma|apotek|gyogyszer|patika|klinik|spital|laborator)/, 'health'],
  [/(karburant|petrol|kastrati|eurogas|\bip\b|tamoil|\beni\b|\bmol\b|shell|omv|benzin)/, 'transport'],
  [/(parfum|kozmet|beauty|berber|parukeri|salon|drogeri|rossmann|\bdm\b)/, 'care'],
  [/(duhan|tobacco|trafik)/, 'habits'],
  [/(pet ?shop|veterin|kafsh)/, 'pets'],
  [/(boutique|butik|fashion|kepuc|veshje|zara|h&m|lc waikiki|elektronik|neptun|euronics)/, 'shopping'],
  [/(hekur|bricolage|mobilje|ikea|jumbo|home)/, 'home'],
];

export function shopKind(merchant) {
  const m = norm(merchant);
  if (!m) return null;
  for (const [re, cat] of SHOPS) if (re.test(m)) return cat;
  return null;
}

const brainOf = (state) => (state.kuponBrain ||= { words: {}, shops: {} });
const shopKey = (k) => (k.nipt ? 'nipt:' + k.nipt.toUpperCase() : k.merchant ? 'name:' + norm(k.merchant) : null);
const tokens = (name) => norm(name).split(' ').filter((t) => t.length >= 2 && !/^\d/.test(t));

// What kind of shop is this? Your past choice first, then the name.
export function shopCategory(state, k) {
  const key = shopKey(k);
  const learned = key && brainOf(state).shops[key];
  if (learned) return { cat: learned, how: 'learned' };
  const kind = shopKind(k.merchant);
  if (kind) return { cat: kind, how: 'shop' };
  return { cat: null, how: null };
}

// Pick a category for one kupon line. how: learned | word | yours | shop | none.
export function categorizeLine(state, name, shopCat = null) {
  const n = norm(name);
  const brain = brainOf(state);
  if (brain.words[n]) return { cat: brain.words[n], how: 'learned' };
  const toks = tokens(name);
  // A single learned word inside the line ("qumesht" taught once, "QUMESHT LOPE 1L" later).
  for (const t of toks) if (t.length >= 4 && brain.words[t]) return { cat: brain.words[t], how: 'learned' };
  const votes = {};
  toks.forEach((t, i) => {
    if (t.length < 3) return;
    const seen = new Set(); // one vote per word and category
    for (const [w, cat] of WORD_LIST) {
      if (w.length < 3 || seen.has(cat)) continue;
      const hit = t === w || (w.length >= 3 && t.startsWith(w)) || (t.length >= 4 && w.startsWith(t));
      // Earlier words in the line usually say what it is ("LENG MOLLE" is juice, not apples).
      // A dish name (sufllaqe, pica, byrek) says more than its ingredients (mish, pule).
      if (hit) seen.add(cat);
      if (hit) votes[cat] = (votes[cat] || 0) + ((i === 0 ? 3 : 2) + (t === w ? 1 : 0)) * (cat === 'eating' ? 2 : 1);
    }
  });
  // Coffee bought in a supermarket is groceries; coffee at a bar is coffee.
  if (votes.groceries && votes.coffee && shopCat === 'coffee') votes.coffee += 3;
  const best = Object.entries(votes).sort((a, b) => b[1] - a[1])[0];
  if (best) {
    // "kafe" sells as groceries in a shop, but at a bar it is a coffee.
    if (best[0] === 'groceries' && shopCat === 'coffee' && toks.some((t) => /^(kafe|caj|uje|leng|coca|fanta|sprite|pepsi|ivi|juice)/.test(t))) return { cat: 'coffee', how: 'word' };
    return { cat: best[0], how: 'word' };
  }
  const mine = suggest(state, name, { limit: 1 })[0];
  if (mine && mine.score >= 60 && mine.cat !== 'income') return { cat: mine.cat, how: 'yours' };
  if (shopCat) return { cat: shopCat, how: 'shop' };
  return { cat: 'other', how: 'none' };
}

// ---------- Item lines ----------
const fold = (s) => norm(s);
const STOP = /(total|totali|shuma|gjithsej|per te paguar|per t ?u paguar|^paguar|per pagese|vlera totale|grand|osszesen|fizetendo)/;
const META = /(nipt|nuis|nivf|nslf|\bnif\b|tel\b|telefon|adres|rruga|lagj|tirane|tirana|durres|kupon|fature|fatur|operator|kasier|arka|\bkodi\b|\bora\b|\bdata\b|artikull|pershkrim|sasia|cmimi|njesi|vlera|tvsh|vat|tax|baza|monedha|kursi|menyra|pagesa|para ne dore|kesh|cash|karte|kartel|kusur|kthim|faleminderit|thank|www|http|nr\b|numri|biznes|subjekt|shpk|sh p k|software|prodhues|zbritje|ulje|discount|mbetja|change|paid|paguar)/;
const UNIT = /^(l|kg|g|gr|ml|cl|m|cm|pc|cope|cop|lt|x)$/i;
const DISCOUNT = /^(ulje|zbritje|discount|kedvezmeny|sconto)/;

// The amount at the end of a line, or null. A tax letter (A, B…) after it is allowed, units (1 L) are not.
function trailingAmount(line) {
  const m = line.match(/(?:^|\s)(-?\d{1,3}(?:[.,]\d{3})*(?:[.,]\d{1,2})?|-?\d+(?:[.,]\d{1,2})?)(?:\s+([A-Za-z]{1,2}))?\s*[*#]?\s*$/);
  if (!m) return null;
  if (m[2] && UNIT.test(m[2])) return null;
  let s = m[1].replace(/ /g, '');
  const dec = s.match(/[.,](\d{1,2})$/);
  const whole = dec ? s.slice(0, -dec[0].length) : s;
  const n = parseFloat(whole.replace(/[.,]/g, '') + (dec ? '.' + dec[1] : ''));
  return Number.isFinite(n) ? { n, at: m.index } : null;
}

// Tidy a product name: drop leading codes, quantities, prices and stray symbols.
function cleanName(s) {
  return s
    .replace(/\s\d+(?:[.,]\d+)?\s*[x*×]\s*\d+(?:[.,]\d+)?.*$/i, '') // " 2 x 50.00 …"
    .replace(/^\s*\d+(?:[.,]\d+)?\s*[x*×]\s*\d+(?:[.,]\d+)?\s+/i, '') // leading "1 x 80.00 " (Rossmann style)
    .replace(/^\s*[\d#*.\-]{3,}\s+/, '') // leading article code
    .replace(/^\s*\d{1,2}\s+(?=\p{L})/u, '') // leading row number
    .replace(/(\s+-?\d+(?:[.,]\d+)?)+\s*$/, '') // trailing number columns
    .replace(/\s+(cop|cope|copë|pc|kg|cop\.)\s*$/i, (m, u, at, str) => { // unit at the end, kept when it is a size ("44 cope", "0.5 kg")
      const before = str.slice(0, at);
      return /\d\s*$/.test(before) && (/kg/i.test(u) || !/(^|\s)1\s*$/.test(before)) ? m : '';
    })
    .replace(/[^\p{L}\p{N}%&.,' /-]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const letters = (s) => (s.match(/\p{L}/gu) || []).length;
const isNumbersLine = (s) => letters(s.replace(/\b[xX]\b|\b(kg|l|lt|cope|copë|cop|pc|leke|lek|all|eur)\b/gi, '')) <= 1 && /\d/.test(s);

// The quantity in "2 x 80.00" (or "0.750 x 450.00" for something weighed), when it matches the line's amount.
function countIn(line, amount) {
  for (const m of String(line || '').matchAll(/(\d+(?:[.,]\d{1,3})?)\s*[x*×]\s*(\d+(?:[.,]\d{1,2})?)/gi)) {
    const q = parseFloat(m[1].replace(',', '.'));
    const p = parseFloat(m[2].replace(',', '.'));
    if (q > 0 && q < 1000 && p > 0 && Math.abs(q * p - amount) <= Math.max(1, amount * 0.01)) return q;
  }
  return null;
}

export function readItems(text, total = null) {
  const lines = text.split('\n').map((l) => fixNumbers(l.trim())).filter(Boolean);
  const HEAD = /(artikull|pershkrim|sasi\w* cmim|description|megnevezes)/;
  const stopAt = lines.findIndex((l, i) => i > 2 && STOP.test(fold(l)) && !HEAD.test(fold(l)) && !/subtotal|nentotal/.test(fold(l)));
  let body = lines.slice(0, stopAt > 0 ? stopAt : lines.length);
  // Items start after the column titles ("Artikull", "Sasi Cmim ... Vlere"), when they can be found.
  const heads = body.map((l, i) => (HEAD.test(fold(l)) ? i : -1)).filter((i) => i >= 0);
  // Some printers put the quantity line first and the name under it (title "Sasia ... Vlefta" above "Artikulli").
  const numFirst = heads.length >= 2 && /sasi/.test(fold(body[heads[0]])) && /artikull/.test(fold(body[heads[heads.length - 1]]));
  if (heads.length) body = body.slice(heads[heads.length - 1] + 1);
  else body = body.slice(Math.min(2, body.length));
  const items = [];
  if (numFirst) {
    for (let i = 0; i + 1 < body.length; i++) {
      const a = trailingAmount(body[i]);
      if (a && isNumbersLine(body[i]) && letters(body[i + 1]) >= 3 && !trailingAmount(body[i + 1]) && !META.test(fold(body[i + 1]))) {
        const name = cleanName(body[i + 1]);
        if (letters(name) >= 3 && a.n > 0 && (total == null || a.n <= total + 0.01)) items.push({ name: name.slice(0, 40), amount: Math.round(a.n * 100) / 100, count: countIn(body[i], a.n) });
        i++;
      }
    }
    if (items.length) return items;
  }
  for (let i = 0; i < body.length; i++) {
    const line = body[i];
    const f = fold(line);
    // "ULJE PER ART. 10%  -8.00": a discount on the line above.
    if (DISCOUNT.test(f)) {
      const d = trailingAmount(line) || (body[i + 1] && isNumbersLine(body[i + 1]) ? trailingAmount(body[i + 1]) : null);
      if (d && items.length && Math.abs(d.n) < items[items.length - 1].amount) items[items.length - 1].amount = Math.round((items[items.length - 1].amount - Math.abs(d.n)) * 100) / 100;
      continue;
    }
    if (letters(line) < 3 || META.test(f)) continue;
    if (/\d{1,2}[./-]\d{1,2}[./-]\d{2,4}|\d{1,2}:\d{2}/.test(line)) continue;
    let amt = trailingAmount(line);
    let name = amt ? line.slice(0, amt.at) : line;
    let qtyLine = line;
    // Name on one line, "qty x price  amount" on the next.
    if ((!amt || letters(cleanName(name)) < 3) && body[i + 1] && isNumbersLine(body[i + 1])) {
      const next = trailingAmount(body[i + 1]);
      if (next) { amt = next; name = line; qtyLine = body[i + 1]; i++; }
    }
    if (!amt || amt.n <= 0) continue;
    name = cleanName(name);
    if (letters(name) < 3) continue;
    if (total != null && amt.n > total + 0.01) continue;
    items.push({ name: name.slice(0, 40), amount: Math.round(amt.n * 100) / 100, count: countIn(qtyLine, amt.n) });
  }
  return items;
}

const sum = (a) => Math.round(a.reduce((s, x) => s + x.amount, 0) * 100) / 100;

// How believable is a reading? Lines that add up to the total win.
export function readScore(items, total) {
  if (!items.length) return 0;
  if (total == null) return items.length;
  const diff = Math.abs(sum(items) - total);
  if (diff < 0.02) return 1000 + items.length;
  if (sum(items) > total * 1.02) return items.length * 0.3;
  return 100 * (sum(items) / total) + items.length;
}

// ---------- The whole kupon ----------
// ocr: { text, total, merchant, date } from the scanner (any of them may be missing); qr: parseFiscalQR() result.
export function buildKupon(state, { text = '', qr = null } = {}) {
  const ocr = parseReceipt(text || '');
  const total = qr?.total ?? ocr.total ?? null;
  const k = {
    id: 'k' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
    iic: qr?.iic || null,
    nipt: qr?.nipt || null,
    merchant: ocr.merchant || '',
    date: qr?.date || ocr.date || null,
    total,
    totalSure: qr?.total != null || ocr.sure,
    fromQR: !!qr,
    lines: [],
  };
  // The shop's NIPT is printed on the kupon too, even without a readable QR.
  if (!k.nipt) { const m = text.match(/\b([A-Z]\d{8}[A-Z])\b/); if (m) k.nipt = m[1]; }
  const shop = shopCategory(state, k);
  k.shopCat = shop.cat;
  let items = readItems(text, total);
  // When the lines add up to more than the total, the last ones are often misreads: trim them.
  // When the lines add up to more than the total, one line is often a misread: drop the one that makes it add up.
  if (total != null && sum(items) > total + 0.01) {
    const extra = Math.round((sum(items) - total) * 100) / 100;
    const j = items.findIndex((it) => Math.abs(it.amount - extra) < 0.02);
    if (j >= 0) items = items.filter((_, i) => i !== j);
  }
  while (total != null && items.length > 1 && sum(items) > total + 0.01 && sum(items.slice(0, -1)) >= total * 0.5) items = items.slice(0, -1);
  if (total != null && sum(items) > total + 0.01) items = [];
  k.lines = items.map(({ count, ...it }) => ({ ...it, qty: readQty(it.name, count), ...categorizeLine(state, it.name, shop.cat) }));
  // Litres and price per litre, for a fuel kupon (used only when the shop or a line is fuel).
  k.fuelRead = readFuel(text, total);
  if (total != null) {
    const rest = Math.round((total - sum(k.lines)) * 100) / 100;
    if (rest >= 0.01) k.lines.push({ name: k.lines.length ? 'Rest of the kupon' : k.merchant || 'Kupon', rest: true, amount: rest, cat: shop.cat || (k.lines.length ? mostCommonCat(k.lines) : 'other'), how: shop.cat ? shop.how : k.lines.length ? 'rest' : 'none' });
  }
  return k;
}

function mostCommonCat(lines) {
  const by = {};
  for (const l of lines) by[l.cat] = (by[l.cat] || 0) + l.amount;
  return Object.entries(by).sort((a, b) => b[1] - a[1])[0]?.[0] || 'other';
}

// Lines grouped into one sum per category, biggest first.
export function splitByCategory(lines) {
  const by = new Map();
  for (const l of lines) {
    if (!(l.amount > 0)) continue;
    const g = by.get(l.cat) || { cat: l.cat, amount: 0, names: [] };
    g.amount = Math.round((g.amount + l.amount) * 100) / 100;
    if (!l.rest) g.names.push(l.name);
    by.set(l.cat, g);
  }
  return [...by.values()].sort((a, b) => b.amount - a.amount);
}

// Remember what you confirmed: each product's category, and the shop's main category.
export function learnFromKupon(state, k) {
  const brain = brainOf(state);
  for (const l of k.lines) {
    if (l.rest || !l.name) continue;
    const n = norm(l.name);
    if (n.length >= 3) brain.words[n] = l.cat;
    // When you corrected a line, also remember its first word, so "QUMESHT LOPE" teaches "qumesht".
    if (l.changed) { const first = tokens(l.name).find((t) => t.length >= 4); if (first) brain.words[first] = l.cat; }
  }
  const key = shopKey(k);
  if (key && k.lines.length) brain.shops[key] = mostCommonCat(k.lines);
  // Keep the memory small.
  const keys = Object.keys(brain.words);
  if (keys.length > 3000) for (const old of keys.slice(0, keys.length - 3000)) delete brain.words[old];
}

export function findDuplicate(state, k) {
  return (state.receipts || []).find((r) => r.id !== k.id && ((k.iic && r.iic === k.iic) || (!k.iic && r.total === k.total && r.date && k.date && Math.abs(r.date - k.date) < 60000 && norm(r.merchant) === norm(k.merchant))));
}

// Used by the scanner to decide if a read is good enough, and which of two reads is better.
export function kuponJudge() {
  const score = (text, qrText) => {
    const qr = parseFiscalQR(qrText);
    const p = parseReceipt(text || '');
    const total = qr?.total ?? p.total;
    return readScore(readItems(text || '', total), total) + (p.sure ? 50 : 0);
  };
  const good = (text, qrText) => score(text, qrText) >= 1000;
  good.score = score;
  return good;
}

// Cash or card, from the kupon's "Menyra e pageses" (way of paying) line.
export function paymentHint(text) {
  const f = norm(text);
  if (/\b(karte|kartele|kartela|card|krediti|debit|visa|mastercard|pos union)\b/.test(f)) return 'card';
  if (/\b(cash|kesh|para ne dore|me para ne dore|keszpenz)\b/.test(f)) return 'cash';
  return null;
}
