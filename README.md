# Map Lasso

Map Lasso is a Chrome extension (Manifest V3) for extracting local business leads from Google Maps. Draw a shape on the map, and it collects businesses inside that area with contact details you can review, track, and export.

## What it does

- Draw a custom area on Google Maps and extract businesses inside it
- Collects business details such as name, category, address, phone, website, rating, and map link
- Finds emails and social links from business websites (when available)
- Formats phone numbers for WhatsApp-ready use
- Lead tracking/status inside the panel
- Export results to CSV or Excel
- Runs on Google Maps domains (`maps.google.*` / `google.*/maps`)

## Install (unpacked)

1. Clone or download this repository.
2. Open `chrome://extensions` in Chrome.
3. Enable **Developer mode**.
4. Click **Load unpacked** and select this project folder.
5. Open Google Maps and launch Map Lasso from the extension popup/panel.

## Usage

1. Open Google Maps and search/browse the area you want.
2. Open Map Lasso.
3. Draw a shape around the target area.
4. Let it scan and collect results.
5. Review leads, then export to CSV/Excel.

Keyboard shortcut (default): `Ctrl+Shift+L` (`Command+Shift+L` on Mac) to toggle the panel.

## Project structure

- `manifest.json` — extension manifest (MV3)
- `background.js` — service worker
- `content/` — content scripts injected on Google Maps (core, UI, CRM, email, main)
- `popup/` — extension popup UI
- `fonts/`, `icons/` — bundled assets
- `ticker-worker.js` — worker used by the extension
- `tests/` — self-check/UI check scripts

## Permissions

- `scripting`, `activeTab`, `storage`, `unlimitedStorage`, `downloads`
- Optional host permissions (`http://*/*`, `https://*/*`) for fetching business site data when needed

## Privacy

See [PRIVACY.md](PRIVACY.md).

## License

See [LICENSE](LICENSE).
