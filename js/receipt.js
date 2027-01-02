// Receipt scanning. The text is read on your phone (Tesseract OCR, bundled with the app);
// the photo is never uploaded anywhere.
//
// Faded thermal paper and crumpled receipts are the hard cases, so each photo is cleaned up
// first (contrast stretched, then shadows and creases evened out), and when the first read
// can't find the total, a second, stronger clean-up is tried.
import { tr } from './i18n.js';

const BASE = new URL('../vendor/tesseract/', import.meta.url).href;
const TESS_URL = BASE + 'tesseract.min.js';

// Receipt languages. English is always read too, because most receipts mix in English words.
export const RECEIPT_LANGS = { sqi: 'Albanian', hun: 'Hungarian' };

function loadScript(src) {
  return new Promise((resolve, reject) => {
    if (window.Tesseract) return resolve();
    const s = document.createElement('script');
    s.src = src;
    s.onload = resolve;
    s.onerror = () => reject(new Error('Could not load the scanner. Try again.'));
    document.head.appendChild(s);
  });
}

// ---------- Image clean-up ----------
function toCanvas(w, h) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

// Spread the greys so faded print becomes dark again (ignores the 1% darkest and lightest).
function stretch(gray) {
  const hist = new Uint32Array(256);
  for (let i = 0; i < gray.length; i++) hist[gray[i]]++;
  const cut = gray.length * 0.01;
  let lo = 0, hi = 255, acc = 0;
  while (lo < 255 && (acc += hist[lo]) < cut) lo++;
  acc = 0;
  while (hi > 0 && (acc += hist[hi]) < cut) hi--;
  if (hi - lo < 10) return gray;
  const k = 255 / (hi - lo);
  const out = new Uint8ClampedArray(gray.length);
  for (let i = 0; i < gray.length; i++) out[i] = (gray[i] - lo) * k;
  return out;
}

// Black-and-white with a local threshold (Bradley): each pixel is compared with its
// neighbourhood, so shadows, folds and uneven light don't swallow the text.
function adaptive(gray, w, h) {
  const integral = new Float64Array((w + 1) * (h + 1));
  for (let y = 0; y < h; y++) {
    let row = 0;
    for (let x = 0; x < w; x++) {
      row += gray[y * w + x];
      integral[(y + 1) * (w + 1) + x + 1] = integral[y * (w + 1) + x + 1] + row;
    }
  }
  const r = Math.max(8, Math.round(Math.max(w, h) / 32));
  const out = new Uint8ClampedArray(gray.length);
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - r), y1 = Math.min(h - 1, y + r);
    for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x - r), x1 = Math.min(w - 1, x + r);
      const count = (x1 - x0 + 1) * (y1 - y0 + 1);
      const sum = integral[(y1 + 1) * (w + 1) + x1 + 1] - integral[y0 * (w + 1) + x1 + 1] - integral[(y1 + 1) * (w + 1) + x0] + integral[y0 * (w + 1) + x0];
      out[y * w + x] = gray[y * w + x] * count < sum * 0.85 ? 0 : 255;
    }
  }
  return out;
}

// Even out shadows and folds while keeping the soft edges of the letters: divide each pixel
// by the brightness of the paper around it.
function flatten(gray, w, h) {
  const integral = new Float64Array((w + 1) * (h + 1));
  for (let y = 0; y < h; y++) {
    let row = 0;
    for (let x = 0; x < w; x++) {
      row += gray[y * w + x];
      integral[(y + 1) * (w + 1) + x + 1] = integral[y * (w + 1) + x + 1] + row;
    }
  }
  const r = Math.max(10, Math.round(Math.max(w, h) / 24));
  const out = new Uint8ClampedArray(gray.length);
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - r), y1 = Math.min(h - 1, y + r);
    for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x - r), x1 = Math.min(w - 1, x + r);
      const count = (x1 - x0 + 1) * (y1 - y0 + 1);
      const mean = (integral[(y1 + 1) * (w + 1) + x1 + 1] - integral[y0 * (w + 1) + x1 + 1] - integral[(y1 + 1) * (w + 1) + x0] + integral[y0 * (w + 1) + x0]) / count;
      // The local mean sits a little below the paper colour because of the text, hence 1.1.
      out[y * w + x] = Math.min(255, (gray[y * w + x] / Math.max(1, mean * 1.1)) * 255);
    }
  }
  return out;
}

function grayToCanvas(gray, w, h) {
  const c = toCanvas(w, h);
  const ctx = c.getContext('2d');
  const img = ctx.createImageData(w, h);
  for (let i = 0, j = 0; i < gray.length; i++, j += 4) {
    img.data[j] = img.data[j + 1] = img.data[j + 2] = gray[i];
    img.data[j + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  return c;
}

// Returns two cleaned-up versions of the photo: a gentle one and a strong one.
// rot: how far to turn the photo clockwise (0, 90, 180, 270) so the text stands upright.
async function prepare(file, rot = 0) {
  const img = await createImageBitmap(file, { imageOrientation: 'from-image' }).catch(() => createImageBitmap(file));
  const turned = rot === 90 || rot === 270;
  const iw = turned ? img.height : img.width, ih = turned ? img.width : img.height;
  const long = Math.max(iw, ih);
  const short = Math.min(iw, ih);
  // Big photos are shrunk so reading is quick; small ones are enlarged so letters are tall enough.
  let scale = Math.min(1, 2400 / long);
  if (short * scale < 900) scale = Math.min(2.5, 900 / short);
  const w = Math.round(iw * scale), h = Math.round(ih * scale);
  const c = toCanvas(w, h);
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.imageSmoothingQuality = 'high';
  ctx.translate(w / 2, h / 2);
  ctx.rotate((rot * Math.PI) / 180);
  const dw = Math.round(img.width * scale), dh = Math.round(img.height * scale);
  ctx.drawImage(img, -dw / 2, -dh / 2, dw, dh);
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  img.close?.();
  const px = ctx.getImageData(0, 0, w, h).data;
  const gray = new Uint8ClampedArray(w * h);
  for (let i = 0, j = 0; i < gray.length; i++, j += 4) gray[i] = px[j] * 0.299 + px[j + 1] * 0.587 + px[j + 2] * 0.114;
  const flat = stretch(flatten(gray, w, h));
  return { gentle: grayToCanvas(flat, w, h), strong: () => grayToCanvas(adaptive(flat, w, h), w, h) };
}

// ---------- Reading the text ----------
const fold = (s) => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
// OCR often reads letters inside words as digits ("T0TAL", "TOTA1"). Undo that for keyword checks.
const asWords = (s) => fold(s).replace(/(?<=[a-z])0|0(?=[a-z])/g, 'o').replace(/(?<=[a-z])1|1(?=[a-z])/g, 'l').replace(/(?<=[a-z])5(?=[a-z])/g, 's');

// Words that mark the total, in English, Albanian and Hungarian (accents removed). One misread
// letter is allowed in "total" (OCR often reads TOTAL as TQTAL or TOTAI).
const TOTAL_WORDS = /(per t.?u paguar|total|totali|\bt[a-z]tal|\btot[a-z]l|shuma|gjithsej|per te paguar|per pagese|vlera totale|amount due|to pay|grand|balance due|tot\b|osszesen|osszeg|fizetendo|vegosszeg|fizetes|summa)/;
const SKIP_WORDS = /^(?!.*\btotali? me tvsh).*(subtotal|sub total|nentotal|vat|tax|tvsh|change|kusur|kthim|mbetja|cash back|discount|zbritje|ulje|pa tvsh|afa\b|visszajar|kedvezmeny|keszpenz|tendered|rendering|cash\b|para ne dore|kartela|nipt|adoszam)/;
// Lines whose amount helps check the total: subtotal + tax, and paid - change.
const PART = {
  sub: /(subtotal|sub total|nentotal|neto|net\b|pa tvsh)/,
  tax: /(^|\W)(vat|tax|tvsh|afa)\b/,
  paid: /(^|\W)(paguar|paid|tendered|cash|kesh|keszpenz|card|karte|kartya)\b/,
  change: /(change|kusur|kthim|mbetja|visszajar)/,
};
const NOT_MERCHANT = /(nipt|nuis|nivf|tel|fatur|kupon|bloku|receipt|nyugta|adoszam|www|http|@|^\W*$|\*{3,}|-{3,}|={3,})/i;

// Fix OCR slips inside amounts: "12,5O" -> "12,50", "I5.20" -> "15.20", "12, 50" -> "12,50".
export function fixNumbers(line) {
  const swap = (t) => t.replace(/[Oo]/g, '0').replace(/[Il]/g, '1').replace(/S/g, '5').replace(/B/g, '8');
  return line
    .replace(/(\d)\s*([.,])\s(\d{2})(?!\d)/g, '$1$2$3')
    .replace(/(?<![\p{L}\d])[\dOoIlSB]+[.,][\dOoIlSB]{2}(?![\p{L}\d])/gu, (t) => ((t.match(/[OoIlSB]/g) || []).length <= 1 && /\d/.test(t) ? swap(t) : t));
}

function numbersIn(line, allowInt = false) {
  if (allowInt) {
    const withDec = numbersIn(line);
    if (withDec.length) return withDec;
    return [...line.matchAll(/(?<![\d.,])(\d{1,3}(?:[.,\s]\d{3})+|\d+)(?![\d.,]*\d)/g)].map((m) => parseFloat(m[1].replace(/[.,\s]/g, ''))).filter((n) => n > 0 && n < 10000000);
  }
  return [...line.matchAll(/(\d{1,3}(?:[.,\s]\d{3})*[.,]\d{2}|\d+[.,]\d{2})(?!\d)/g)].map((m) => {
    let n = m[1].replace(/\s/g, '');
    const lastSep = Math.max(n.lastIndexOf(','), n.lastIndexOf('.'));
    n = n.slice(0, lastSep).replace(/[.,]/g, '') + '.' + n.slice(lastSep + 1);
    return parseFloat(n);
  });
}

export function parseReceipt(text) {
  const lines = text.split('\n').map((l) => fixNumbers(l.trim())).filter(Boolean);
  const words = lines.map(asWords);
  const amountOn = (i) => {
    let n = numbersIn(lines[i], true);
    // The amount is sometimes printed on the line below the word.
    if (!n.length && lines[i + 1] && !TOTAL_WORDS.test(words[i + 1]) && !SKIP_WORDS.test(words[i + 1])) n = numbersIn(lines[i + 1], true);
    return n.length ? n[n.length - 1] : null;
  };
  let total = null;
  let sure = false;
  const parts = {};
  words.forEach((w, i) => {
    for (const [k, re] of Object.entries(PART)) if (parts[k] == null && re.test(w) && !(k === 'paid' && TOTAL_WORDS.test(w))) parts[k] = amountOn(i);
    if (!TOTAL_WORDS.test(w) || SKIP_WORDS.test(w)) return;
    const n = amountOn(i);
    if (n != null) { total = n; sure = true; }
  });
  // Cross-check with subtotal + tax and with paid - change.
  const near = (a, b) => a != null && b != null && Math.abs(a - b) < 0.02;
  const bySum = parts.sub != null && parts.tax != null && parts.tax < parts.sub ? Math.round((parts.sub + parts.tax) * 100) / 100 : null;
  const byChange = parts.paid != null && parts.change != null && parts.paid > parts.change ? Math.round((parts.paid - parts.change) * 100) / 100 : null;
  if (total == null || !sure) {
    if (bySum != null && (byChange == null || near(bySum, byChange))) { total = bySum; sure = true; }
    else if (byChange != null && bySum == null) { total = byChange; sure = true; }
  } else if (bySum != null && !near(total, bySum) && near(bySum, byChange)) {
    total = bySum; // two independent sums agree, so the "Total" line was misread
  }
  if (total == null) {
    const all = lines.filter((l, i) => !SKIP_WORDS.test(words[i]) && !PART.paid.test(words[i]) && !/\d{1,2}[./-]\d{1,2}[./-]\d{2,4}/.test(l)).flatMap((l) => numbersIn(l)).filter((n) => n < 1000000);
    if (all.length) total = Math.max(...all);
  }
  const merchant = (lines.slice(0, 8).find((l) => /\p{L}{3,}/u.test(l) && !/\d{4,}/.test(l) && !NOT_MERCHANT.test(fold(l)) && !TOTAL_WORDS.test(asWords(l))) || '')
    .replace(/[^\p{L}\p{N}&' -]/gu, '').replace(/\s+/g, ' ').trim();
  let date = null;
  const ymd = text.match(/(20\d{2})[./-](\d{1,2})[./-](\d{1,2})/);
  const dmy = text.match(/(\d{1,2})[./-](\d{1,2})[./-](\d{2,4})/);
  if (ymd) date = new Date(+ymd[1], +ymd[2] - 1, +ymd[3], 12);
  else if (dmy) {
    let y = +dmy[3];
    if (y < 100) y += 2000;
    date = new Date(y, +dmy[2] - 1, +dmy[1], 12);
  }
  if (date && (isNaN(date) || date > new Date() || date.getFullYear() < 2000)) date = null;
  return { total, sure, merchant: merchant.slice(0, 40), date: date ? date.getTime() : null, text };
}

// ---------- QR code ----------
// Every Albanian kupon tatimor has a QR code with the exact total, date and the shop's NIPT.
// Phones with a built-in QR reader (Android Chrome) use it; others use the bundled jsQR.
const JSQR_URL = new URL('../vendor/jsqr/jsQR.min.js', import.meta.url).href;
function loadJsQR() {
  return new Promise((resolve, reject) => {
    if (window.jsQR) return resolve(window.jsQR);
    const s = document.createElement('script');
    s.src = JSQR_URL;
    s.onload = () => resolve(window.jsQR);
    s.onerror = reject;
    document.head.appendChild(s);
  });
}
// The QR code is printed upright with the text, so its top edge tells how the photo is turned.
function uprightTurn(dx, dy) {
  const quarter = Math.round(Math.atan2(dy, dx) / (Math.PI / 2));
  return ((4 - quarter) % 4) * 90 % 360;
}
export async function readQR(file) {
  try {
    const img = await createImageBitmap(file, { imageOrientation: 'from-image' }).catch(() => createImageBitmap(file));
    try {
      if ('BarcodeDetector' in window) {
        try {
          const found = await new window.BarcodeDetector({ formats: ['qr_code'] }).detect(img);
          if (found[0]?.rawValue) {
            const [tl, tr] = found[0].cornerPoints || [];
            return { data: found[0].rawValue, rot: tl && tr ? uprightTurn(tr.x - tl.x, tr.y - tl.y) : 0 };
          }
        } catch {}
      }
      const jsQR = await loadJsQR();
      // Try a few sizes: the QR is a small part of the photo.
      for (const long of [1400, 2200, 900]) {
        const scale = Math.min(1, long / Math.max(img.width, img.height));
        const w = Math.round(img.width * scale), h = Math.round(img.height * scale);
        const c = toCanvas(w, h);
        const ctx = c.getContext('2d', { willReadFrequently: true });
        ctx.drawImage(img, 0, 0, w, h);
        const hit = jsQR(ctx.getImageData(0, 0, w, h).data, w, h, { inversionAttempts: 'dontInvert' });
        if (hit?.data) {
          const { topLeftCorner: tl, topRightCorner: tr } = hit.location;
          return { data: hit.data, rot: uprightTurn(tr.x - tl.x, tr.y - tl.y) };
        }
        if (scale === 1) break;
      }
    } finally {
      img.close?.();
    }
  } catch {}
  return null;
}

// lang: the extra receipt language besides English, e.g. 'sqi' or 'hun'.
// good(text, qrText): optional check that a read is good enough to skip more passes; good.score compares reads.
export async function scanReceipt(file, onProgress = () => {}, { lang = 'sqi', good = null } = {}) {
  onProgress(tr('Loading the scanner…'));
  const qrP = readQR(file);
  await loadScript(TESS_URL);
  let pass = tr('Reading the receipt…');
  onProgress(pass);
  const worker = await window.Tesseract.createWorker(['eng', RECEIPT_LANGS[lang] ? lang : 'sqi'], 1, {
    workerPath: BASE + 'worker.min.js',
    corePath: BASE,
    langPath: BASE + 'lang',
    logger: (m) => {
      if (m.status === 'recognizing text') onProgress(`${pass} ${Math.round(m.progress * 100)}%`);
    },
  });
  try {
    const qr = await qrP;
    const qrText = qr?.data || null;
    const score = (t) => (good ? good.score(t, qrText) : parseReceipt(t).sure ? 1000 : parseReceipt(t).total != null ? 10 : 0);
    const done = (t) => (good ? good(t, qrText) : parseReceipt(t).sure);
    const reads = [];
    const read = async (rot, strong = false) => {
      const pics = await prepare(file, rot);
      const out = await worker.recognize(strong ? pics.strong() : pics.gentle);
      const text = out.data.text || '';
      reads.push({ text, rot, score: score(text) });
      return text;
    };
    // Photos of kupons are often taken sideways. The QR code says which way is up;
    // without one, the other turns are tried when the first read makes no sense.
    const first = qr ? qr.rot : 0;
    if (!done(await read(first)) && !qr) {
      for (const rot of [90, 270]) {
        pass = tr('Looking closer…');
        if (done(await read(rot))) break;
      }
    }
    let best = reads.reduce((a, b) => (b.score > a.score ? b : a));
    if (!done(best.text)) {
      // Faded or crumpled: try again with a stronger clean-up and keep the better read.
      pass = tr('Looking closer…');
      await read(best.rot, true);
      best = reads.reduce((a, b) => (b.score > a.score ? b : a));
    }
    const p = parseReceipt(best.text);
    const others = reads.filter((r) => r !== best).map((r) => parseReceipt(r.text));
    return { ...p, merchant: p.merchant || others.find((o) => o.merchant)?.merchant || '', date: p.date || others.find((o) => o.date)?.date || null, qr: qrText };
  } finally {
    worker.terminate();
  }
}
