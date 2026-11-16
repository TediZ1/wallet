# Wallet

A personal expense tracker that understands what you type ("sand 12" → Cat sand, 12) and
learns how often you buy things (cat sand every ~3 weeks, barber every ~5 weeks).

- Installable web app (PWA): works in the browser and installs on Android from Chrome.
- Works offline. No server, no account: data stays on the device, encrypted with AES-GCM
  using a key derived from a 6-digit PIN (PBKDF2-SHA256, 310k iterations).
- Accounts for cash, cards and bank, with transfers between them.
- Cycles are found automatically after 3 purchases; you can also set one by hand.
- Receipt scanning reads the photo on the device (Tesseract.js bundled in `vendor/`).
- Backups are encrypted files; CSV export for spreadsheets.

## Run locally
    python3 -m http.server 8000   # then open http://localhost:8000

## Files
- `js/brain.js` – recognition (fuzzy matching + learned words) and cycle detection
- `js/dictionary.js` – built-in categories and common items
- `js/store.js` – encrypted storage in IndexedDB
- `js/receipt.js` – on-device receipt reading
- `js/app.js` – the UI
- `sw.js`, `manifest.webmanifest` – offline + install

Deploy: any static host over HTTPS (GitHub Pages). Bump `VERSION` in `sw.js` on each release.
