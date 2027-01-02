/* Training Tracker service worker — offline app shell */
const CACHE = "tp-tracker-v50";
const SHELL = [
  "./",
  "./index.html",
  "./privacy.html",
  "./vendor/supabase-js-2.111.0.min.js",
  "./js/auth-config.js",
  "./js/auth-client.js",
  "./js/auth-ui.js",
  "./js/program-store.js",
  "./js/session-store.js",
  "./js/programme-records.js",
  "./js/missed-reasons.js",
  "./js/settings-store.js",
  "./js/consent-store.js",
  "./js/push-store.js",
  "./js/account-data.js",
  "./js/coach-store.js",
  "./js/profile-ui.js",
  "./js/programme-counts.js",
  "./js/programme-ui.js",
  "./program.json",
  "./manifest.webmanifest",
  "./icon-192.png",
  "./icon-512.png",
  "./icon-512-maskable.png",
  "./apple-touch-icon.png"
];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  // Auth and future Data API traffic must reach Supabase directly. In particular,
  // never turn a failed cross-origin SDK request into a cached index.html response.
  if (url.origin !== self.location.origin) return;
  // Always try network first for program.json so an updated program is picked up,
  // fall back to cache when offline.
  if (url.pathname.endsWith("program.json")) {
    e.respondWith(
      fetch(req).then((r) => {
        const copy = r.clone();
        caches.open(CACHE).then((c) => c.put(req, copy));
        return r;
      }).catch(() => caches.match(req))
    );
    return;
  }
  // Cache-first for the app shell.
  e.respondWith(
    caches.match(req).then((hit) => hit || fetch(req).then((r) => {
      if (r.ok) {
        const copy = r.clone();
        caches.open(CACHE).then((c) => c.put(req, copy));
      }
      return r;
    }).catch(() => caches.match("./index.html")))
  );
});

/* Notifications. The server sends only a kind, and the words live here, so what a lock screen
   shows is fixed and can never name a workout. An unknown kind still shows something: a phone
   withdraws the permission from an app that receives a push and shows nothing. */
const NOTICES = {
  "session-open": { title: "Your workout is still open",
    body: "Tap to finish it. Already finished? Opening the app saves it." },
  "programme-update": { title: "Your coach has updated your programme",
    body: "Tap to see it. Nothing changes until you choose to use it." }
};
/* A coach works at any hour, so at night, by this phone's own clock, this one makes no sound. */
function quiet(kind) {
  const hour = new Date().getHours();
  return kind === "programme-update" && (hour < 7 || hour >= 21);
}
self.addEventListener("push", (e) => {
  let kind = "";
  try { kind = String(e.data.json().kind || ""); } catch (_) {}
  const note = NOTICES[kind] || { title: "Training Tracker", body: "Tap to open the app." };
  const options = { body: note.body, tag: kind || "app", icon: "./icon-192.png" };
  if (quiet(kind)) options.silent = true;
  e.waitUntil(self.registration.showNotification(note.title, options));
});
/* The title says which one was tapped: an iPhone does not promise to hand back a tag or data.
   An open app is asked, never navigated, because loading a page would drop what is on it. */
self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  const home = self.registration.scope;
  const programme = e.notification.title === NOTICES["programme-update"].title;
  e.waitUntil(self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((list) => {
    const open = list.find((c) => c.url.startsWith(home));
    if (!open) return self.clients.openWindow(programme ? home + "#programme" : home);
    if (programme) open.postMessage({ type: "open-programme" });
    return open.focus();
  }));
});
