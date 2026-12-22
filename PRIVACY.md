# Privacy Policy — Map Lasso

_Applies to Map Lasso version 2.6.5_

Map Lasso is a browser extension that helps you extract publicly listed business
information from the Google Maps tab you have open, into local CSV / Excel
files. It is designed to keep your data on your machine.

## What the extension does

1. **Reads the Google Maps page you have open** (in your active tab) to find
   business listings inside an area you draw, and reads the corresponding
   public place pages to verify each business's location.
2. **Optionally reads business websites** (only their home page and one
   contact/about page) to find publicly published e-mail addresses and social
   links. This feature requires an explicit, optional permission
   ("website access") that you grant through a single Chrome prompt. Without
   that grant the feature simply does not run. The reader only fetches
   http(s) URLs on the **standard web ports (80/443)** with a
   **public-looking hostname** (dotted domain with an alphabetic or punycode
   TLD, or a public IP literal) — non-standard ports, embedded credentials
   (user@host) and non-public/private host names are refused before any
   request is made.
3. **Stores your leads, lead statuses and notes in your browser**
   (chrome.storage.local on your own computer). Nothing is synced to any
   server by this extension.

## What is never done

- No analytics, no telemetry, no tracking pixels.
- No accounts, no sign-ups, no account data of any kind.
- No selling, sharing or renting of data. There is no server that could
  receive it.
- No remote code is ever loaded — all extension code ships inside the package
  (the UI embeds the open-source Inter typeface).
- Internal/private network addresses (10.x, 192.168.x, 172.16–31.x,
  100.64.x CGNAT, 127.x loopback, 169.254.x link-local, unique-local IPv6
  fc00::/7, IPv4-mapped private addresses, TEST-NET/documentation ranges,
  multicast/reserved — in every notation, including 6to4/Teredo tunneling
  forms) are never fetched by the website reader. Public IP literals and
  internationalised (IDN/punycode) domains ARE crawlable — they are ordinary
  public websites — while every private/special range stays refused.
- **Known browser limitation (documented):** a public DOMAIN NAME that
  resolves to an internal IP address ("DNS rebinding") passes every
  string-level check a browser extension can perform. Plain MV3 `fetch()`
  offers no way to verify the resolved IP before the request. The exposure is
  bounded: website reading only runs after you explicitly grant the optional
  permission and start the email finder yourself.

## Network requests (complete list)

| Request | When | Destination |
| --- | --- | --- |
| Google Maps pages | while an extraction runs, in the tab you have open | google.com (the site you are already using) |
| Business websites | only if you granted the optional permission, while the email finder runs | the business websites listed on the extracted leads |

## Data stored

- `gml_lastRun` — your last extraction results (businesses inside the drawn shape).
- `gml_leads` — your lead tracker: statuses, notes, first/last-seen dates (max 12,000 records; oldest untouched "new"/"lost" records are pruned first).
- `gml_settings` — your panel settings (categories, filters, thoroughness).
- `gml_runState` — run bookkeeping.

All of it lives in your browser's local extension storage. Uninstalling the
extension removes it.

## Permissions and why

| Permission | Why |
| --- | --- |
| `storage` / `unlimitedStorage` | saving your leads, statuses, notes and settings locally |
| `activeTab` / `scripting` | injecting the panel into the Google Maps tab you are looking at |
| `downloads` | saving the CSV / Excel file |
| optional `http://*/*`, `https://*/*` | the website reader (email finder) — requested on demand, never at install |

## Contact

This build is provided as-is for personal lead-generation use. Please review
Google Maps' terms of service regarding automated access before heavy use.
