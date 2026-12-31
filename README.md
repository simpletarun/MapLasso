# Map Lasso

Map Lasso is a Chrome extension (Manifest V3) that turns a Google Maps area into a lead list. Draw a shape on the map, collect the businesses inside it, and export the results for outreach.

## Demo

![Map Lasso demo](assets/map-lasso-demo.gif)

## Features

- **Draw to select an area** — lasso, circle, or rectangle directly on Google Maps.
- **Extract business leads** — name, category, address, phone, website, rating, and Google Maps link.
- **WhatsApp-ready phones** — phone numbers are normalized to international format (auto-detects country code from the selected area, with manual override).
- **Email & social discovery** — finds emails and social links from business websites when available.
- **Lead tracking** — mark and manage lead status inside the panel.
- **Export** — download results as CSV or Excel (`.xlsx`); export respects the active filter.
- **Works across Google Maps domains** — supports `google.*/maps` and `maps.google.*`.

## Install (unpacked)

1. Clone or download this repository (or grab the zip from [Releases](https://github.com/simpletarun/MapLasso/releases)).
2. Open `chrome://extensions` in Chrome.
3. Enable **Developer mode**.
4. Click **Load unpacked** and select the project folder.

## How to use

1. Open [Google Maps](https://www.google.com/maps) and navigate to your target area.
2. Open Map Lasso extension icon
3. Pick a draw tool and outline the area you want to scan.
4. Review the collected leads in the panel (filter, check status, find emails as needed).
5. Export to **CSV** or **Excel**.

> Tip: Leave the country code empty to auto-detect it from the drawn area, or enter one manually to control phone formatting.

## Project structure

```text
.
├── manifest.json        # Extension manifest (MV3)
├── background.js        # Service worker
├── content/             # Content scripts (core, UI, CRM, email, main)
├── popup/               # Extension popup
├── icons/               # Extension icons
├── fonts/               # Bundled font (Inter)
├── ticker-worker.js     # Worker used by the extension
└── tests/               # Self-check / UI check scripts
```

## Permissions

| Permission | Why |
|---|---|
| `scripting`, `activeTab` | Inject/run the panel on the active Google Maps tab |
| `storage`, `unlimitedStorage` | Save leads/settings locally |
| `downloads` | Export CSV/Excel files |
| `http://*/*`, `https://*/*` (optional) | Fetch business websites for email/social discovery (only when used) |

## Privacy

Map Lasso runs locally in your browser. See [PRIVACY.md](PRIVACY.md) for details.

## License

[MIT](LICENSE)
