// Fuel and km: how far the car goes between refuels, what a km costs, and where fuel is cheapest.
// Pure logic with no screens, so it can be tested in Node.
//
// A refuel is an ordinary expense with a `fuel` part:
//   tx.fuel = { vehicleId, odo, litres, full, station }
//   odo     the total km on the dashboard (the odometer) when you filled up, or null
//   litres  how many litres went in, or null (often printed on the kupon)
//   full    true when the tank was filled to the top
//   station the fuel station's brand, e.g. "Shell"
// The km maths uses "full tank to full tank": the fuel put in at the second full tank is what the
// car burned since the first one. Refuels without km are simply left out of the km maths.
import { norm } from './brain.js';

const DAY = 86400000;
const round = (n, d = 2) => Math.round(n * 10 ** d) / 10 ** d;

// Words that mean fuel, in Albanian, English and Hungarian (accents already removed by norm()).
const FUEL = /\b(fuel|fuelsave|nafte|nafta|naft|benzin\w*|diesel|dizel|eurodiesel|eurodizel|karburant\w*|lpg|autogas|petrol|gasoline|gazolaj|gazoil|uzemanyag|tankolas|unleaded|blu ?diesel|v ?power|upower|oktan)\b/;
export const isFuelName = (name) => {
  const n = norm(name);
  return FUEL.test(n);
};

// Fuel station brands seen in Albania and Hungary. Anything else keeps the shop's own name.
const BRANDS = [
  [/\bshell\b/, 'Shell'], [/kastrati/, 'Kastrati'], [/eurogas/, 'Eurogas'], [/tamoil/, 'Tamoil'], [/\beni\b/, 'Eni'],
  [/\bmol\b/, 'MOL'], [/\bomv\b/, 'OMV'], [/\bip\b|italiana petroli/, 'IP'], [/alpet/, 'Alpet'], [/\bgulf\b/, 'Gulf'],
  [/lukoil/, 'Lukoil'], [/\bkastro\b/, 'Kastro'], [/\bdea\b/, 'DEA'], [/\bpetrol\b.*vrana|vrana/, 'Vrana'], [/\bauchan\b/, 'Auchan'],
  [/\bavia\b/, 'Avia'], [/\bbp\b/, 'BP'], [/orlen/, 'Orlen'], [/\bgas ?oil|kaonik/, 'Kaonik'],
];
const STATION_WORDS = /(karburant|petrol|benzin|gas station|pike karburanti|stacion|tankstelle|benzinkut|\bfuel\b)/;
export function stationName(merchant) {
  const n = norm(merchant);
  if (!n) return '';
  for (const [re, name] of BRANDS) if (re.test(n)) return name;
  // "KARBURANT ALBA SHPK" → "Alba"
  const words = n.replace(/\b(shpk|sh p k|sha|ltd|kft|zrt|srl|karburant\w*|pike|stacion\w*|benzin\w*|petrol)\b/g, ' ').trim().split(/\s+/).filter(Boolean);
  const name = (words.slice(0, 2).join(' ') || n).slice(0, 24);
  return name.replace(/\b\p{L}/gu, (c) => c.toUpperCase());
}
export const isFuelStation = (merchant) => {
  const n = norm(merchant);
  return !!n && (BRANDS.some(([re]) => re.test(n)) || STATION_WORDS.test(n));
};

// ---------- Reading litres from a kupon ----------
// A decimal written either way: "16.85", "16,850". Thousands separators don't appear in litres or prices per litre.
const num = (s) => parseFloat(String(s).replace(',', '.'));
const N = '(\\d{1,4}(?:[.,]\\d{1,3})?)';
const decimals = (s) => (String(s).match(/[.,](\d+)$/)?.[1].length || 0);

// { litres, price } read from the kupon text, or null. total (the kupon's total) helps pick which
// number is the litres and which the price.
export function readFuel(text, total = null) {
  const lines = String(text || '').split('\n').map((l) => l.trim()).filter(Boolean);
  if (!lines.length) return null;
  const fuelAt = lines.map((l, i) => (isFuelName(l) ? i : -1)).filter((i) => i >= 0);
  // Look at each fuel line and the two lines under it; with no fuel word, at the whole kupon.
  const zones = fuelAt.length ? fuelAt.map((i) => lines.slice(i, i + 3).join('  ')) : [lines.join('  ')];
  const near = (a, b) => b != null && Math.abs(a - b) <= Math.max(1, b * 0.02);
  for (const z of zones) {
    // "16.85 L x 178.00" or "16,85 LT"
    const withUnit = z.match(new RegExp(N + '\\s*(?:l|lt|ltr|litra|liter|litri)\\b', 'i'));
    const times = [...z.matchAll(new RegExp(N + '\\s*(?:l|lt|ltr|litra|liter|litri)?\\s*[x*×]\\s*' + N, 'gi'))];
    for (const m of times) {
      if (!fuelAt.length && !withUnit) break; // no fuel word and no "L": not sure enough
      const a = num(m[1]);
      const b = num(m[2]);
      if (!(a > 0 && b > 0)) continue;
      if (total != null && !near(a * b, total)) continue;
      let litres;
      if (withUnit && num(withUnit[1]) === a) litres = a;
      else if (withUnit && num(withUnit[1]) === b) litres = b;
      else if (a < 5 && b >= 5) litres = b; // a price in euros
      else if (b < 5 && a >= 5) litres = a;
      else if (decimals(m[1]) === 3 && decimals(m[2]) !== 3) litres = a;
      else if (decimals(m[2]) === 3 && decimals(m[1]) !== 3) litres = b;
      else litres = Math.min(a, b);
      const price = litres === a ? b : a;
      if (litres > 0 && litres <= 200) return { litres: round(litres), price: round(total != null ? total / litres : price) };
    }
    if (withUnit) {
      const litres = num(withUnit[1]);
      if (litres > 0 && litres <= 200) return { litres: round(litres), price: total != null ? round(total / litres) : null };
    }
  }
  return null;
}

// ---------- Cars ----------
// One car to start; the list allows a second one later.
export function vehicles(state) {
  state.vehicles ||= [];
  if (!state.vehicles.length) state.vehicles.push({ id: 'car1', name: '' });
  return state.vehicles;
}
export const defaultVehicle = (state) => vehicles(state)[0];

// Every refuel of one car, oldest first.
export function fills(state, vehicleId = null) {
  const vid = vehicleId || defaultVehicle(state).id;
  const first = defaultVehicle(state).id;
  // Fuel typed before this feature (e.g. "Fuel 3000") counts as a refuel without km, so the next one has a start.
  const fuelItems = new Set((state.items || []).filter((i) => isFuelName(i.name)).map((i) => i.id));
  return state.txs
    .filter((t) => t.type === 'expense' && (t.fuel ? (t.fuel.vehicleId || first) === vid : vid === first && fuelItems.has(t.itemId)))
    .map((t) => {
      const f = t.fuel || {};
      return { id: t.id, date: t.date, amount: f.amount || t.amount, odo: f.odo ?? null, litres: f.litres ?? null, full: f.full !== false, station: f.station || '' };
    })
    .sort((a, b) => a.date - b.date || (a.odo ?? 0) - (b.odo ?? 0));
}

// The last km typed before a date, to show "last time: 123,450 km" and catch typing mistakes.
export function lastOdo(state, vehicleId = null, before = Infinity, skipId = null) {
  const f = fills(state, vehicleId).filter((x) => x.odo != null && x.date <= before && x.id !== skipId);
  return f.length ? f[f.length - 1] : null;
}

// Stretches of road from one full tank to the next.
export function segments(list) {
  const out = [];
  let start = null; // the last full tank with km
  let between = []; // refuels since then
  for (const f of list) {
    if (start) between.push(f);
    if (!(f.full && f.odo != null)) continue;
    if (start && f.odo > start.odo) {
      const km = f.odo - start.odo;
      const litresKnown = between.every((x) => x.litres != null);
      const litres = litresKnown ? between.reduce((s, x) => s + x.litres, 0) : null;
      const cost = between.reduce((s, x) => s + x.amount, 0);
      out.push({ from: start, to: f, km, litres: litres != null ? round(litres) : null, cost: round(cost), days: Math.max(0, (f.date - start.date) / DAY), station: start.station });
    }
    start = f;
    between = [];
  }
  return out;
}

// Everything the Car card shows.
export function carStats(state, vehicleId = null, now = Date.now()) {
  const list = fills(state, vehicleId);
  const segs = segments(list);
  const last = list[list.length - 1] || null;
  const withOdo = list.filter((f) => f.odo != null);
  const km = segs.reduce((s, x) => s + x.km, 0);
  const cost = segs.reduce((s, x) => s + x.cost, 0);
  const litSegs = segs.filter((x) => x.litres != null);
  const litKm = litSegs.reduce((s, x) => s + x.km, 0);
  const lit = litSegs.reduce((s, x) => s + x.litres, 0);
  let kmPerDay = null;
  if (withOdo.length >= 2) {
    const a = withOdo[0];
    const b = withOdo[withOdo.length - 1];
    const days = (b.date - a.date) / DAY;
    if (days >= 1 && b.odo > a.odo) kmPerDay = (b.odo - a.odo) / days;
  }
  const kmPerTank = segs.length ? km / segs.length : null;
  // When the next refuel is likely: usual km between full tanks, at the usual km a day.
  let next = null;
  if (last && kmPerTank && kmPerDay) {
    const daysSince = Math.max(0, (now - last.date) / DAY);
    const kmSince = daysSince * kmPerDay;
    const kmLeft = Math.max(0, kmPerTank - kmSince);
    next = { kmSince: Math.round(kmSince), kmLeft: Math.round(kmLeft), daysLeft: Math.round(kmLeft / kmPerDay), date: now + (kmLeft / kmPerDay) * DAY };
  }
  // This month's fuel.
  const d = new Date(now);
  const mFrom = new Date(d.getFullYear(), d.getMonth(), 1).getTime();
  const month = list.filter((f) => f.date >= mFrom && f.date <= now);
  return {
    fills: list,
    segments: segs,
    last,
    km,
    perKm: km ? round(cost / km) : null,
    per100: litKm ? round((lit / litKm) * 100, 1) : null,
    kmPerDay: kmPerDay != null ? round(kmPerDay, 1) : null,
    kmPerTank: kmPerTank != null ? Math.round(kmPerTank) : null,
    next,
    monthSpent: round(month.reduce((s, f) => s + f.amount, 0)),
    monthFills: month.length,
    stations: stationStats(list, segs),
  };
}

// Price per litre at each station, cheapest first. Km per tank is only given for a station with
// at least 3 full-tank stretches, because driving changes it much more than the fuel does.
export function stationStats(list, segs = segments(list)) {
  const by = new Map();
  for (const f of list) {
    const key = f.station || '';
    if (!key) continue;
    const s = by.get(key) || { station: key, fills: 0, litres: 0, paid: 0, lastPrice: null, lastDate: 0, segs: [] };
    s.fills++;
    if (f.litres) {
      s.litres += f.litres;
      s.paid += f.amount;
      if (f.date >= s.lastDate) { s.lastPrice = round(f.amount / f.litres); s.lastDate = f.date; }
    }
    by.set(key, s);
  }
  for (const g of segs) { const s = by.get(g.station); if (s) s.segs.push(g); }
  const out = [...by.values()].map((s) => {
    const km = s.segs.reduce((a, g) => a + g.km, 0);
    const cost = s.segs.reduce((a, g) => a + g.cost, 0);
    return {
      station: s.station,
      fills: s.fills,
      avgPrice: s.litres ? round(s.paid / s.litres) : null,
      lastPrice: s.lastPrice,
      perKm: s.segs.length >= 3 && km ? round(cost / km) : null,
      stretches: s.segs.length,
    };
  });
  return out.sort((a, b) => (a.avgPrice ?? Infinity) - (b.avgPrice ?? Infinity) || b.fills - a.fills);
}

// Quick checks on a new refuel: is the km lower than last time, or a very long way from it?
export function checkOdo(state, odo, date, vehicleId = null, skipId = null) {
  if (odo == null) return null;
  const prev = lastOdo(state, vehicleId, date, skipId);
  if (!prev) return null;
  if (odo < prev.odo) return { kind: 'lower', prev };
  if (odo - prev.odo > 3000) return { kind: 'far', prev, km: odo - prev.odo };
  return { kind: 'ok', prev, km: odo - prev.odo };
}
