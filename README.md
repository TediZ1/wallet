# Wallet

A personal expense tracker that understands what you type ("sand 12" → Cat sand, 12) and
learns how often you buy things (cat sand every ~3 weeks, barber every ~5 weeks).

- Installable web app (PWA): works in the browser and installs on Android from Chrome.
- Works offline. No server, no account: data stays on the device, encrypted with AES-GCM
  using a key derived from a 6-digit PIN (PBKDF2-SHA256, 310k iterations).
- Accounts for cash, cards and bank, with transfers between them.
- Cycles are found automatically after 3 purchases; you can also set one by hand.
- Receipt scanning reads the photo on the device (Tesseract.js bundled in `vendor/`), in English
  plus Albanian or Hungarian (Settings → Receipt language). Photos are cleaned up first (shadows
  and folds evened out, faded print darkened), and the total is double-checked against
  subtotal + tax and paid − change.
- Understands Albanian and Hungarian words as well as English ("kenyér 450", "bukë 80 kesh").
- Amounts can be little sums: `12+3.50`.
- Installs on Android (Install button) and iPhone (Share → Add to Home Screen).
- Light, dark or follow-the-phone look.
- Backups are encrypted files; CSV export for spreadsheets.

## Run locally
    python3 -m http.server 8000   # then open http://localhost:8000

## Files
- `js/brain.js` – recognition (fuzzy matching + learned words) and cycle detection
- `js/dictionary.js` – built-in categories and common items
- `js/store.js` – encrypted storage in IndexedDB
- `js/receipt.js` – on-device receipt reading
- `js/extras.js` – budgets, prices, month in review, bank CSV import
- `js/bills.js`, `js/bills-ui.js` – bills with a due day, one-tap Paid, and "free to spend" (what is left this month minus bills still to pay)
- `js/theme.js` – applies the chosen light/dark look before the page draws
- `js/app.js` – the UI
- `sw.js`, `manifest.webmanifest` – offline + install

Deploy: any static host over HTTPS (GitHub Pages). Bump `VERSION` in `sw.js` (and `APP_VERSION`
in `js/app.js`) on each release; open copies of the app then offer a "Reload" button.
The scanner files are cached separately (`SCANNER` in `sw.js`); bump that only when `vendor/` changes.

## Live copy and test copy

- **Test copy:** this repository (TediZ1/wallet), at https://tediz1.github.io/wallet/. New versions land here first.
- **Live copy:** the TediZ1/wallet-live repository, at https://tediz1.github.io/wallet-live/, used for real finances. It gets a version only when it is released from here. No TEST mark.
- Each copy keeps its own data on the phone (separate database and offline files per address). Don't use Chrome's "Clear site data" for tediz1.github.io: it would empty both.
- Nothing you type into the app is ever sent to GitHub: this repository only holds the app's code.
