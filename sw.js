const CACHE = "lapoizwind-v10";
const TILES = "lapoizwind-tiles";
const SHELL = [
  "./", "index.html", "styles.css", "app.js", "logic.js", "admin.js", "profile.js", "github.js", "config.js", "manifest.webmanifest",
  "data/spots.json",
  "icons/icon-192.png", "icons/icon-512.png", "icons/windguru.png", "icons/spot.svg",
  "vendor/leaflet/leaflet.js", "vendor/leaflet/leaflet.css",
  "vendor/leaflet/images/marker-icon.png", "vendor/leaflet/images/marker-shadow.png",
  "vendor/leaflet/images/layers.png",
];

self.addEventListener("install", (e) => {
  // "reload" : ne pas reprendre une copie périmée du cache HTTP du navigateur.
  e.waitUntil(caches.open(CACHE)
    .then((c) => c.addAll(SHELL.map((u) => new Request(u, { cache: "reload" }))))
    .then(() => self.skipWaiting()));
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE && k !== TILES).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);

  // Prévisions : gérées par l'app (cache localStorage), on laisse passer.
  if (url.hostname.endsWith("open-meteo.com")) return;

  // Tuiles de carte : cache au fil de l'eau pour consultation hors ligne.
  if (url.hostname.endsWith("tile.openstreetmap.org")) {
    e.respondWith(
      caches.open(TILES).then(async (c) => {
        const hit = await c.match(req);
        if (hit) return hit;
        const res = await fetch(req);
        if (res.ok || res.type === "opaque") c.put(req, res.clone());
        return res;
      })
    );
    return;
  }

  // Fichiers de l'app et données : réseau d'abord (revalidé auprès du serveur), cache en secours.
  if (url.origin === self.location.origin) {
    e.respondWith(
      fetch(req, { cache: "no-cache" })
        .then((res) => {
          if (res.ok) {
            const copy = res.clone();
            caches.open(CACHE).then((c) => c.put(req, copy));
          }
          return res;
        })
        .catch(() => caches.match(req, { ignoreSearch: true }))
    );
  }
});
