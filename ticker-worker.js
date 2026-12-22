/* Map Lasso — ticker-worker.js (v2.5.0)
 * Throttle-proof timer source for the content scripts' G.u.sleep().
 * Chrome throttles PAGE timers in a hidden tab (down to one firing per
 * minute after ~5 minutes), which made extraction runs look dead whenever
 * the user switched tabs. A Dedicated Worker's timers are NOT
 * visibility-throttled, so every pacing sleep resolves through here.
 *
 * The content script first tries to create this worker from a blob URL
 * (no extra file). This extension-URL copy is the FALLBACK for pages /
 * Chrome versions where blob workers are blocked by CSP — the file is
 * listed in manifest.web_accessible_resources so a content script may
 * construct `new Worker(chrome.runtime.getURL('ticker-worker.js'))`.
 * Protocol: { id, ms } in -> the same id back out after ms milliseconds.
 */
'use strict';
self.onmessage = function (e) {
  const d = e.data;
  setTimeout(function () { postMessage(d.id); }, d.ms | 0);
};
