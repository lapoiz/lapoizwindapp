import { gh } from "./github.js";
import { initAdmin, renderAdmin, renderEditor } from "./admin.js";
import * as Logic from "./logic.js";

const { DIR_LABELS, LEVELS, DIR_SCORE, hasCoords, localDateStr, tideHeightAt, tideExtremes, hoursOfDay, weather, sailFor } = Logic;
const CFG = window.APP_CONFIG;
const TIDE_LABELS = { top: "Top", ok: "OK", warn: "Attention", ko: "KO", none: "—" };
const DIR_NAMES = { "-1": "Impossible", 0: "Déconseillé", 1: "OK", 2: "Top" };
const DEFAULT_PROFILE = { home: { name: "Paris", lat: 48.8566, lng: 2.3522 }, weight: 75, sails: [6, 9, 12] };

const store = {
  get(key, fallback) {
    try { const v = localStorage.getItem(key); return v ? JSON.parse(v) : fallback; } catch { return fallback; }
  },
  set(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* quota */ }
  },
};

const state = {
  spots: [],
  forecast: null,
  fetchedAt: null,
  settings: { windMin: CFG.windMin, windMax: CFG.windMax, ...DEFAULT_PROFILE, ...store.get("settings", {}) },
  favorites: new Set(store.get("favorites", [])),
  day: null,
  position: null,
  filters: { q: "", region: "", navigable: false, foil: false, sort: "best" },
  map: null,
};

const $ = (sel) => document.querySelector(sel);
const view = $("#view");

// ---------- Utilitaires ----------

function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

const ALLOWED_TAGS = new Set(["P", "STRONG", "EM", "B", "I", "BR", "UL", "OL", "LI", "A", "SPAN", "U"]);
function sanitizeHtml(html) {
  if (!html) return "";
  const doc = new DOMParser().parseFromString(`<div>${html}</div>`, "text/html");
  const walk = (node) => {
    for (const child of [...node.childNodes]) {
      if (child.nodeType === Node.ELEMENT_NODE) {
        walk(child);
        if (!ALLOWED_TAGS.has(child.tagName)) {
          child.replaceWith(...child.childNodes);
          continue;
        }
        for (const attr of [...child.attributes]) {
          const keep = child.tagName === "A" && attr.name === "href" && /^https?:/i.test(attr.value);
          if (!keep) child.removeAttribute(attr.name);
        }
        if (child.tagName === "A") { child.target = "_blank"; child.rel = "noopener"; }
      } else if (child.nodeType !== Node.TEXT_NODE) {
        child.remove();
      }
    }
  };
  walk(doc.body.firstChild);
  return doc.body.firstChild.innerHTML;
}

// Anciennes URL Windguru (index.php?sc=123) → format actuel (windguru.cz/123).
function fixLink(url) {
  const m = /windguru\.cz\/.*[?&]sc=(\d+)/.exec(url || "");
  return m ? `https://www.windguru.cz/${m[1]}` : url;
}

function stars(note) {
  if (note == null) return "";
  const full = Math.floor(note);
  return "★".repeat(full) + (note - full >= 0.5 ? "½" : "");
}

function fmtDuration(min) {
  if (!min) return "—";
  const h = Math.floor(min / 60), m = String(min % 60).padStart(2, "0");
  return h ? `${h}h${m}` : `${m} min`;
}

function haversineKm(a, b) {
  const R = 6371, rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad, dLng = (b.lng - a.lng) * rad;
  const x = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(x));
}

function dayLabel(dateStr, index) {
  if (index === 0) return "Aujourd'hui";
  if (index === 1) return "Demain";
  return new Date(dateStr + "T12:00").toLocaleDateString("fr-FR", { weekday: "short", day: "numeric" });
}

function showBanner(msg) {
  const b = $("#banner");
  b.hidden = !msg;
  b.textContent = msg || "";
}

// ---------- Profil : point de départ, trajets, aile, fiabilité ----------

const homeName = () => state.settings.home?.name || "Paris";
const isParisDefault = () => {
  const h = state.settings.home;
  return !h || (Math.abs(h.lat - 48.8566) < 0.05 && Math.abs(h.lng - 2.3522) < 0.05);
};

// Durée et distance de trajet : valeurs de l'Excel depuis Paris, sinon calcul routier OSRM (ou estimation).
function travelFor(spot) {
  if (isParisDefault() && spot.timeMin) return { min: spot.timeMin, km: spot.distKm, toll: spot.toll };
  const t = state.travel?.[spot.id];
  if (t) return t;
  if (!hasCoords(spot) || !state.settings.home) return null;
  const km = Math.round(haversineKm(state.settings.home, spot) * 1.3);
  return { km, min: Math.round((km / 80) * 60), approx: true };
}

async function loadTravel() {
  const h = state.settings.home;
  if (!h || isParisDefault()) { state.travel = null; return; }
  const spots = state.spots.filter(hasCoords);
  const key = `${h.lat},${h.lng}|` + spots.map((s) => `${s.id}:${s.lat},${s.lng}`).join("|");
  const cached = store.get("travel", null);
  if (cached?.key === key) { state.travel = cached.data; return; }
  try {
    const coords = [h, ...spots].map((p) => `${p.lng},${p.lat}`).join(";");
    const r = await fetch(`https://router.project-osrm.org/table/v1/driving/${coords}?sources=0&annotations=duration,distance`);
    const j = await r.json();
    if (j.code !== "Ok") throw new Error(j.code);
    const data = {};
    spots.forEach((s, k) => {
      const d = j.durations[0][k + 1], m = j.distances[0][k + 1];
      if (d != null) data[s.id] = { min: Math.round(d / 60), km: Math.round(m / 1000) };
    });
    state.travel = data;
    store.set("travel", { key, data });
  } catch {
    state.travel = null;
  }
}

const sailText = (s) => (!s ? "" : s.note === "under" ? `${s.size}+` : s.note === "over" ? `${s.size}−` : `${s.size}`);
const RELIA = {
  good: { icon: "✅", label: "Fiable", help: "Les deux modèles météo sont d'accord." },
  medium: { icon: "〰️", label: "Assez fiable", help: "Les deux modèles météo diffèrent un peu." },
  low: { icon: "⚠️", label: "Incertain", help: "Les deux modèles météo ne sont pas d'accord : prévision à surveiller." },
};

function bestSessions(n = 3) {
  if (!state.forecast) return [];
  const today = localDateStr(), nowHour = new Date().getHours();
  const days = availableDays().filter((d) => d >= today);
  const rel = { good: 10, medium: 0, low: -15 };
  const all = [];
  for (const spot of state.spots) {
    for (const d of days) {
      const sum = daySummary(spot, d);
      if (LEVELS[sum.level].rank < 2 || sum.good < 2) continue;
      if (d === today && !sum.hours.some((h) => h.hour >= nowHour && LEVELS[h.level].rank >= 2)) continue;
      const t = travelFor(spot);
      const score = LEVELS[sum.level].rank * 100 + sum.good * 5 + (rel[sum.reliability] ?? 0)
        + (spot.rating ?? 2.5) * 2 + (state.favorites.has(spot.id) ? 8 : 0) - (t?.min ?? 180) / 30;
      all.push({ spot, d, sum, score });
    }
  }
  all.sort((a, b) => b.score - a.score);
  const seen = new Set(), out = [];
  for (const x of all) {
    if (seen.has(x.spot.id)) continue;
    seen.add(x.spot.id);
    out.push(x);
    if (out.length === n) break;
  }
  return out;
}

// ---------- Données ----------

async function loadSpots() {
  // Connecté : lecture directe sur GitHub, pour voir ses modifications sans attendre la publication du site.
  if (gh.loggedIn) {
    try {
      const { data } = await gh.readSpots();
      state.spots = data.spots;
      store.set("spots", data.spots);
      return;
    } catch { /* repli sur la version publiée */ }
  }
  try {
    const res = await fetch(CFG.dataUrl, { cache: "no-cache" });
    if (!res.ok) throw new Error(res.status);
    const data = await res.json();
    state.spots = data.spots;
    store.set("spots", data.spots);
  } catch {
    state.spots = store.get("spots", []);
    if (!state.spots.length) showBanner("Impossible de charger les spots. Vérifie ta connexion.");
  }
}

function forecastKey() {
  return "v4|" + state.spots.filter(hasCoords).map((s) => `${s.id}:${s.lat},${s.lng}`).join("|");
}

async function loadForecast(force = false) {
  const key = forecastKey();
  const cached = store.get("forecast", null);
  const fresh = cached && cached.key === key && Date.now() - cached.fetchedAt < CFG.forecastTtlMinutes * 60000;
  if (cached && cached.key === key) {
    state.forecast = cached.data;
    state.fetchedAt = cached.fetchedAt;
  }
  if (fresh && !force) return;
  if (!state.spots.some(hasCoords)) return;
  $("#refreshBtn").classList.add("spin");
  try {
    const data = await Logic.fetchForecast(state.spots);
    state.forecast = data;
    state.fetchedAt = Date.now();
    store.set("forecast", { key, fetchedAt: state.fetchedAt, data });
    showBanner("");
  } catch {
    showBanner(state.forecast
      ? `Hors ligne : prévisions du ${new Date(state.fetchedAt).toLocaleString("fr-FR", { dateStyle: "short", timeStyle: "short" })}`
      : "Prévisions indisponibles (pas de connexion).");
  } finally {
    $("#refreshBtn").classList.remove("spin");
  }
}

// ---------- Calcul des conditions (voir logic.js) ----------

const evalHour = (spot, f, i) => Logic.evalHour(spot, f, i, state.settings);
const daySummary = (spot, date) => Logic.daySummary(spot, state.forecast?.[spot.id], date, state.settings);

// ---------- Rendu : jours ----------

function availableDays() {
  const any = state.forecast && Object.values(state.forecast)[0];
  if (any) return any.days.map((d) => d.date);
  return Array.from({ length: 7 }, (_, i) => localDateStr(new Date(Date.now() + i * 86400000)));
}

function renderDays() {
  const days = availableDays();
  const today = localDateStr();
  const future = days.filter((d) => d >= today);
  if (!state.dayChosen || !future.includes(state.day)) {
    // Par défaut : aujourd'hui, ou demain si le soleil est déjà couché.
    let pick = future[0] || days[0];
    const any = state.forecast && Object.values(state.forecast)[0];
    const sun = any?.days.find((d) => d.date === pick);
    if (pick === today && sun && new Date() > new Date(sun.sunset) && future[1]) pick = future[1];
    state.day = pick;
  }
  $("#days").innerHTML = future.map((d, i) =>
    `<button data-day="${d}" class="${d === state.day ? "active" : ""}">${esc(dayLabel(d, i))}</button>`).join("");
}

$("#days").addEventListener("click", (e) => {
  const b = e.target.closest("button[data-day]");
  if (!b) return;
  state.day = b.dataset.day;
  state.dayChosen = true;
  render();
});

// ---------- Rendu : liste ----------

function filteredSpots(favOnly) {
  const { q, region, navigable, foil, sort } = state.filters;
  const needle = q.trim().toLowerCase();
  let list = state.spots.map((s) => ({ spot: s, sum: daySummary(s, state.day) }));
  list = list.filter(({ spot, sum }) =>
    (!favOnly || state.favorites.has(spot.id)) &&
    (!region || spot.regionCode === region) &&
    (!foil || spot.foil) &&
    (!navigable || LEVELS[sum.level].rank >= 2) &&
    (!needle || `${spot.name} ${spot.region}`.toLowerCase().includes(needle)));

  const byName = (a, b) => a.spot.name.localeCompare(b.spot.name, "fr");
  const cmp = {
    best: (a, b) => LEVELS[b.sum.level].rank - LEVELS[a.sum.level].rank || b.sum.good - a.sum.good || (b.spot.rating ?? 0) - (a.spot.rating ?? 0) || byName(a, b),
    near: (a, b) => (a.dist ?? 1e9) - (b.dist ?? 1e9),
    paris: (a, b) => (travelFor(a.spot)?.min ?? 1e9) - (travelFor(b.spot)?.min ?? 1e9),
    rating: (a, b) => (b.spot.rating ?? 0) - (a.spot.rating ?? 0) || byName(a, b),
    name: byName,
  }[sort];
  if (state.position) list.forEach((x) => { if (hasCoords(x.spot)) x.dist = haversineKm(state.position, x.spot); });
  return list.sort(cmp);
}

function stripHtml(hours) {
  if (!hours.length) return "";
  return `<div class="strip">${hours.map((h) => `<div class="${h.level}" title="${h.hour}h"></div>`).join("")}</div>
    <div class="strip-labels"><span>${hours[0].hour}h</span><span>${hours[hours.length - 1].hour}h</span></div>`;
}

function spotCard({ spot, sum, dist }) {
  const fav = state.favorites.has(spot.id);
  const t = travelFor(spot);
  const info = [spot.region, stars(spot.rating), dist != null ? `${Math.round(dist)} km` : t ? `${fmtDuration(t.min)} de ${homeName()}` : ""]
    .filter(Boolean).join(" · ");
  const dayInfo = state.forecast?.[spot.id]?.days.find((d) => d.date === state.day);
  const wx = weather(dayInfo?.code);
  const wxHtml = wx ? `<span class="wx" title="${wx.label}">${wx.icon} ${Math.round(dayInfo.tmin)}°/${Math.round(dayInfo.tmax)}°</span>` : "";
  const good = LEVELS[sum.level].rank >= 1;
  const sailHtml = good && sum.sails?.length ? `<span title="Aile conseillée">🪁 ${sum.sails.join("/")} m²</span>` : "";
  const reliaHtml = good && sum.reliability === "low" ? `<span class="relia-low" title="${RELIA.low.help}">⚠️ incertain</span>` : "";
  const details = sum.level === "none" ? "" :
    `${sum.window ? `<span>⏱ ${sum.window}</span>` : ""}<span title="Vent moyen en journée">💨 min ${Math.round(sum.minSpeed)} · max ${Math.round(sum.maxSpeed)} nds</span>${sailHtml}${wxHtml}${reliaHtml}`;
  return `<a class="spot lvl-${sum.level}" href="#/spot/${encodeURIComponent(spot.id)}">
    <div class="spot-head">
      <h2>${esc(spot.name)}</h2>
      <button class="fav ${fav ? "on" : ""}" data-fav="${esc(spot.id)}" aria-label="Favori">${fav ? "★" : "☆"}</button>
    </div>
    <div class="meta">${esc(info)}</div>
    <div class="summary"><span class="badge ${sum.level}">${LEVELS[sum.level].label}</span>${details}</div>
    ${stripHtml(sum.hours)}
  </a>`;
}

function shortDay(d) {
  const today = localDateStr(), tomorrow = localDateStr(new Date(Date.now() + 86400000));
  if (d === today) return "Aujourd'hui";
  if (d === tomorrow) return "Demain";
  const s = new Date(d + "T12:00").toLocaleDateString("fr-FR", { weekday: "short", day: "numeric" });
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function bestSessionsHtml() {
  const best = bestSessions(3);
  if (!best.length) return "";
  return `<div class="card best"><h3>🏆 Meilleurs créneaux de la semaine</h3>
    ${best.map(({ spot, d, sum }) => {
      const info = state.forecast[spot.id].days.find((x) => x.date === d);
      const wx = weather(info?.code);
      const t = travelFor(spot);
      return `<a class="best-item" href="#/spot/${encodeURIComponent(spot.id)}/${d}">
        <div><span class="badge ${sum.level}">${LEVELS[sum.level].label}</span> <b>${shortDay(d)}</b> · ${esc(spot.name)} · ${sum.window || ""}</div>
        <small>💨 ${sum.winMin}–${sum.winMax} nds${sum.sails?.length ? ` · 🪁 ${sum.sails.join("/")} m²` : ""}${wx ? ` · ${wx.icon} ${Math.round(info.tmax)}°` : ""}${t ? ` · 🚗 ${fmtDuration(t.min)}` : ""}${sum.reliability ? ` · ${RELIA[sum.reliability].icon}` : ""}</small>
      </a>`;
    }).join("")}
  </div>`;
}

function renderList(favOnly = false) {
  const regions = [...new Map(state.spots.map((s) => [s.regionCode, s.region])).entries()];
  const f = state.filters;
  const list = filteredSpots(favOnly);
  view.innerHTML = `
    <div class="filters">
      <input type="search" id="q" placeholder="Rechercher un spot…" value="${esc(f.q)}">
      <div class="row">
        <select id="region"><option value="">Toutes les régions</option>
          ${regions.map(([c, n]) => `<option value="${esc(c)}" ${c === f.region ? "selected" : ""}>${esc(n)}</option>`).join("")}
        </select>
        <select id="sort">
          ${[["best", "Conditions"], ["near", "Plus proches (GPS)"], ["paris", `Proches de ${homeName()}`], ["rating", "Note"], ["name", "Nom"]]
            .map(([v, l]) => `<option value="${v}" ${v === f.sort ? "selected" : ""}>${l}</option>`).join("")}
        </select>
      </div>
      <div class="chips">
        <button class="chip ${f.navigable ? "on" : ""}" data-chip="navigable">✅ Navigables</button>
        <button class="chip ${f.foil ? "on" : ""}" data-chip="foil">🏄 Foil</button>
      </div>
    </div>
    <div class="count">${list.length} spot${list.length > 1 ? "s" : ""}${state.forecast ? "" : " · prévisions en cours de chargement…"}</div>
    ${gh.loggedIn && !favOnly ? `<a class="btn secondary add-spot" href="#/new">➕ Ajouter un spot</a>` : ""}
    ${favOnly ? "" : bestSessionsHtml()}
    ${list.length ? list.map(spotCard).join("") : `<div class="empty">${favOnly ? "Aucun favori. Touche ☆ sur un spot pour l'ajouter." : "Aucun spot ne correspond."}</div>`}
    <div class="legend">
      <span><i style="background:var(--top)"></i>Top</span><span><i style="background:var(--ok)"></i>Bon</span>
      <span><i style="background:var(--warn)"></i>Moyen</span><span><i style="background:var(--ko)"></i>Impossible</span>
      <span><i style="background:var(--nowind)"></i>Pas assez de vent</span>
    </div>`;

  $("#q").addEventListener("input", (e) => { f.q = e.target.value; rerenderKeepFocus(favOnly); });
  $("#region").addEventListener("change", (e) => { f.region = e.target.value; renderList(favOnly); });
  $("#sort").addEventListener("change", async (e) => {
    f.sort = e.target.value;
    if (f.sort === "near" && !state.position) await locate();
    renderList(favOnly);
  });
  view.querySelectorAll("[data-chip]").forEach((b) => b.addEventListener("click", () => {
    f[b.dataset.chip] = !f[b.dataset.chip];
    renderList(favOnly);
  }));
}

function rerenderKeepFocus(favOnly) {
  const pos = $("#q").selectionStart;
  renderList(favOnly);
  const q = $("#q");
  q.focus();
  q.setSelectionRange(pos, pos);
}

function locate() {
  return new Promise((resolve) => {
    if (!navigator.geolocation) return resolve();
    navigator.geolocation.getCurrentPosition(
      (p) => { state.position = { lat: p.coords.latitude, lng: p.coords.longitude }; resolve(); },
      () => { showBanner("Position GPS indisponible (autorise la localisation)."); resolve(); },
      { enableHighAccuracy: false, timeout: 10000, maximumAge: 600000 });
  });
}

view.addEventListener("click", (e) => {
  const b = e.target.closest("[data-fav]");
  if (!b) return;
  e.preventDefault();
  e.stopPropagation();
  const id = b.dataset.fav;
  state.favorites.has(id) ? state.favorites.delete(id) : state.favorites.add(id);
  store.set("favorites", [...state.favorites]);
  render();
});

// ---------- Rendu : carte ----------

const LEVEL_COLORS = { top: "#19c37d", ok: "#7ed957", warn: "#ffb020", ko: "#ef4d4d", nowind: "#5b6f82", none: "#8aa0b4" };

function renderMap() {
  view.classList.add("map-mode");
  const mf = state.mapFilters || (state.mapFilters = { navigable: false, fav: false });
  view.innerHTML = `<div id="map"></div>
    <div class="map-filters">
      <button class="chip ${mf.navigable ? "on" : ""}" data-mf="navigable">✅ Navigables</button>
      <button class="chip ${mf.fav ? "on" : ""}" data-mf="fav">★ Favoris</button>
    </div>`;
  view.querySelectorAll("[data-mf]").forEach((b) => b.addEventListener("click", () => {
    mf[b.dataset.mf] = !mf[b.dataset.mf];
    state.mapView = { center: state.map.getCenter(), zoom: state.map.getZoom() };
    render();
  }));
  const map = L.map("map", { zoomControl: true });
  state.map = map;
  L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
    maxZoom: 18, attribution: "© OpenStreetMap",
  }).addTo(map);
  const pts = [];
  for (const spot of state.spots.filter(hasCoords)) {
    const sum = daySummary(spot, state.day);
    if (mf.navigable && LEVELS[sum.level].rank < 2) continue;
    if (mf.fav && !state.favorites.has(spot.id)) continue;
    // Flèche au meilleur moment de la journée (sinon vers 14h).
    const pick = sum.hours.reduce((b, h) => (!b || LEVELS[h.level].rank > LEVELS[b.level].rank ? h : b), null)
      ?? sum.hours.find((h) => h.hour === 14);
    const color = LEVEL_COLORS[sum.level];
    const html = pick?.dir != null
      ? `<div class="wmark"><svg viewBox="0 0 24 24" style="transform:rotate(${pick.dir + 180}deg)"><path d="M12 2 L19 21 L12 16 L5 21 Z" fill="${color}" stroke="#fff" stroke-width="1.6" stroke-linejoin="round"/></svg><span>${pick.speed}</span></div>`
      : `<div class="wmark"><span class="dot" style="background:${color}"></span></div>`;
    const m = L.marker([spot.lat, spot.lng], { icon: L.divIcon({ className: "", html, iconSize: [36, 36], iconAnchor: [18, 18] }) }).addTo(map);
    m.bindPopup(`<b>${esc(spot.name)}</b><br>${LEVELS[sum.level].label}${sum.window ? ` · ${sum.window}` : ""}
      ${pick?.speed != null ? `<br>💨 ${pick.speed} nds ${DIR_LABELS[pick.sector]} à ${pick.hour}h` : ""}
      <br><a class="btn" href="#/spot/${encodeURIComponent(spot.id)}">Voir le spot</a>`);
    pts.push([spot.lat, spot.lng]);
  }
  const focus = state.mapFocus && state.spots.find((s) => s.id === state.mapFocus);
  if (focus && hasCoords(focus)) map.setView([focus.lat, focus.lng], 12);
  else if (state.mapView) map.setView(state.mapView.center, state.mapView.zoom);
  else if (pts.length) map.fitBounds(pts, { padding: [30, 30] });
  else map.setView([46.6, 2.4], 5);
  state.mapFocus = null;
  state.mapView = null;
  if (state.position) L.circleMarker([state.position.lat, state.position.lng], { radius: 7, color: "#2fa3ff", fillOpacity: 1 }).addTo(map);
}

// ---------- Rendu : semaine ----------

function renderWeek() {
  const today = localDateStr();
  const days = availableDays().filter((d) => d >= today);
  const wf = state.weekFilters || (state.weekFilters = { fav: false });
  const rows = state.spots
    .filter((s) => !wf.fav || state.favorites.has(s.id))
    .map((spot) => {
      const sums = days.map((d) => daySummary(spot, d));
      return { spot, sums, total: sums.reduce((a, s) => a + (LEVELS[s.level].rank >= 2 ? s.good : 0), 0) };
    })
    .sort((a, b) => b.total - a.total || a.spot.name.localeCompare(b.spot.name, "fr"));
  view.innerHTML = `
    <div class="chips" style="margin-bottom:10px">
      <button class="chip ${wf.fav ? "on" : ""}" id="weekFav">★ Favoris uniquement</button>
    </div>
    ${state.forecast ? `<div class="week-wrap"><table class="week">
      <thead><tr><th>Spot</th>${days.map((d) => `<th>${shortDay(d).replace("Aujourd'hui", "Auj.")}</th>`).join("")}</tr></thead>
      <tbody>${rows.map(({ spot, sums }) => `<tr>
        <th>${state.favorites.has(spot.id) ? "★ " : ""}${esc(spot.name)}</th>
        ${sums.map((s, k) => `<td class="wcell ${s.level}"><a href="#/spot/${encodeURIComponent(spot.id)}/${days[k]}" title="${LEVELS[s.level].label}${s.window ? " " + s.window : ""}">${LEVELS[s.level].rank >= 2 ? s.good + "h" : LEVELS[s.level].rank === 1 ? "~" : ""}</a></td>`).join("")}
      </tr>`).join("")}</tbody></table></div>
      <p class="note">Nombre d'heures navigables (Bon ou Top) en journée. « ~ » = conditions moyennes. Touche une case pour ouvrir le spot ce jour-là.</p>`
      : `<div class="empty">Prévisions en cours de chargement…</div>`}
    <div class="legend">
      <span><i style="background:var(--top)"></i>Top</span><span><i style="background:var(--ok)"></i>Bon</span>
      <span><i style="background:var(--warn)"></i>Moyen</span><span><i style="background:var(--ko)"></i>Impossible</span>
      <span><i style="background:var(--nowind)"></i>Pas assez de vent</span>
    </div>`;
  $("#weekFav").addEventListener("click", () => { wf.fav = !wf.fav; renderWeek(); });
}

// ---------- Rendu : détail ----------

function windRose(spot, current) {
  const cx = 75, cy = 75, r = 62, r0 = 18;
  const colors = { top: "#19c37d", ok: "#7ed957", warn: "#ffb020", ko: "#ef4d4d" };
  const pt = (angle, radius) => {
    const a = (angle - 90) * Math.PI / 180;
    return [cx + radius * Math.cos(a), cy + radius * Math.sin(a)];
  };
  let svg = `<svg viewBox="0 0 150 150" width="150" height="150" role="img" aria-label="Orientations du spot">`;
  spot.dirs.forEach((v, i) => {
    const a1 = i * 22.5 - 11.25, a2 = i * 22.5 + 11.25;
    const [x1, y1] = pt(a1, r), [x2, y2] = pt(a2, r), [x3, y3] = pt(a2, r0), [x4, y4] = pt(a1, r0);
    svg += `<path d="M${x1},${y1} A${r},${r} 0 0 1 ${x2},${y2} L${x3},${y3} A${r0},${r0} 0 0 0 ${x4},${y4} Z"
      fill="${colors[DIR_SCORE[v]]}" stroke="#0b1d2e" stroke-width="1.5"><title>${DIR_LABELS[i]} : ${DIR_NAMES[v]}</title></path>`;
  });
  for (const [lbl, ang] of [["N", 0], ["E", 90], ["S", 180], ["O", 270]]) {
    const [x, y] = pt(ang, r - 9);
    svg += `<text x="${x}" y="${y + 4}" text-anchor="middle" font-size="11" font-weight="700" fill="#08131d">${lbl}</text>`;
  }
  if (current?.dir != null) {
    // La flèche indique d'où vient le vent vers le centre.
    const [x1, y1] = pt(current.dir, r + 2), [x2, y2] = pt(current.dir, 4);
    svg += `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="#fff" stroke-width="3" marker-end="url(#ah)"/>
      <defs><marker id="ah" markerWidth="6" markerHeight="6" refX="3" refY="3" orient="auto"><path d="M0,0 L6,3 L0,6 Z" fill="#fff"/></marker></defs>`;
  }
  return svg + `</svg>`;
}

function arrow(dir) {
  return `<span class="arrow" style="transform:rotate(${dir + 180}deg)">↑</span>`;
}

const fmtTime = (d) => d.toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" });

// Graphique de la journée : vent moyen, rafales, niveau par heure et courbe de marée.
function dayChart(spot, f, date, extremes) {
  const base = f.time.findIndex((t) => t.startsWith(date));
  if (base < 0) return "";
  const H0 = 6, H1 = 22, W = 340, padL = 26, padR = 8, top = 30, windH = 110, gap = 14, tideH = spot.links?.tide ? 42 : 0;
  const Hsvg = top + windH + 18 + (tideH ? gap + tideH + 10 : 0);
  const x = (h) => padL + ((h - H0) / (H1 - H0)) * (W - padL - padR);
  const hrs = [];
  for (let h = H0; h <= H1; h++) {
    const i = base + h;
    if (f.speed[i] == null) continue;
    hrs.push({ h, i, e: evalHour(spot, f, i) });
  }
  if (!hrs.length) return "";
  const { windMin, windMax } = state.settings;
  const ymax = Math.ceil(Math.max(windMin + 5, ...hrs.map((p) => p.e.gust ?? 0)) / 5) * 5;
  const y = (v) => top + windH - (v / ymax) * windH;
  const day = f.days.find((d) => d.date === date);
  const sunrise = day ? new Date(day.sunrise) : null, sunset = day ? new Date(day.sunset) : null;
  const hourOf = (d) => d.getHours() + d.getMinutes() / 60;
  const colors = { top: "#19c37d", ok: "#7ed957", warn: "#ffb020", ko: "#ef4d4d", nowind: "#5b6f82", none: "transparent" };
  const step = (W - padL - padR) / (H1 - H0);

  let svg = `<svg viewBox="0 0 ${W} ${Hsvg}" class="chart" role="img" aria-label="Vent et marée de la journée">`;
  for (const p of hrs) {
    svg += `<rect x="${x(p.h) - step / 2}" y="${top}" width="${step}" height="${windH}" fill="${colors[p.e.level]}" opacity=".28"/>`;
  }
  if (sunrise && hourOf(sunrise) > H0) svg += `<rect x="${x(H0) - step / 2}" y="${top}" width="${x(hourOf(sunrise)) - x(H0) + step / 2}" height="${windH + (tideH ? gap + tideH + 18 : 0)}" fill="#000" opacity=".35"/>`;
  if (sunset && hourOf(sunset) < H1) svg += `<rect x="${x(hourOf(sunset))}" y="${top}" width="${x(H1) + step / 2 - x(hourOf(sunset))}" height="${windH + (tideH ? gap + tideH + 18 : 0)}" fill="#000" opacity=".35"/>`;
  for (const v of [0, ymax / 2, ymax]) {
    svg += `<line x1="${padL}" x2="${W - padR}" y1="${y(v)}" y2="${y(v)}" stroke="#2b4d6c" stroke-width=".6"/>
      <text x="${padL - 4}" y="${y(v) + 3}" text-anchor="end" font-size="8" fill="#9db6cc">${v}</text>`;
  }
  for (const v of [windMin, windMax].filter((v) => v <= ymax)) {
    svg += `<line x1="${padL}" x2="${W - padR}" y1="${y(v)}" y2="${y(v)}" stroke="#ffd23f" stroke-width=".8" stroke-dasharray="3 3"/>`;
  }
  const path = (key) => hrs.filter((p) => p.e[key] != null).map((p, k) => `${k ? "L" : "M"}${x(p.h).toFixed(1)},${y(p.e[key]).toFixed(1)}`).join("");
  const alt = hrs.filter((p) => f.speed2?.[p.i] != null)
    .map((p, k) => `${k ? "L" : "M"}${x(p.h).toFixed(1)},${y(Math.min(f.speed2[p.i], ymax)).toFixed(1)}`).join("");
  svg += `<path d="${path("gust")}" fill="none" stroke="#9db6cc" stroke-width="1.4" stroke-dasharray="4 3"/>
    ${alt ? `<path d="${alt}" fill="none" stroke="#c38bff" stroke-width="1.4" stroke-dasharray="1.5 2.5"/>` : ""}
    <path d="${path("speed")}" fill="none" stroke="#fff" stroke-width="2.2"/>`;
  for (let h = H0; h <= H1; h += 2) {
    svg += `<text x="${x(h)}" y="${top + windH + 12}" text-anchor="middle" font-size="8" fill="#9db6cc">${h}h</text>`;
    const wx = weather(f.code?.[base + h], f.isDay?.[base + h]);
    if (wx) svg += `<text x="${x(h)}" y="12" text-anchor="middle" font-size="11"><title>${wx.label}</title>${wx.icon}</text>`;
    if (f.temp?.[base + h] != null) svg += `<text x="${x(h)}" y="24" text-anchor="middle" font-size="8" fill="#eaf3fb">${Math.round(f.temp[base + h])}°</text>`;
  }

  if (tideH) {
    const t0 = top + windH + 18 + gap;
    const pts = [];
    for (let h = H0; h <= H1; h += 0.25) {
      const v = tideHeightAt(spot, f, base + h);
      if (v != null) pts.push([h, v]);
    }
    if (pts.length > 1) {
      const lo = Math.min(...pts.map((p) => p[1])), hi = Math.max(...pts.map((p) => p[1]));
      const ty = (v) => t0 + tideH - ((v - lo) / Math.max(hi - lo, 0.5)) * (tideH - 10);
      const line = pts.map(([h, v], k) => `${k ? "L" : "M"}${x(h).toFixed(1)},${ty(v).toFixed(1)}`).join("");
      svg += `<path d="${line}L${x(pts[pts.length - 1][0])},${t0 + tideH}L${x(pts[0][0])},${t0 + tideH}Z" fill="#2fa3ff" opacity=".35"/>
        <path d="${line}" fill="none" stroke="#2fa3ff" stroke-width="1.5"/>
        <text x="${padL - 4}" y="${t0 + 8}" text-anchor="end" font-size="8" fill="#9db6cc">🌊</text>`;
      for (const e of extremes) {
        const hh = hourOf(e.when);
        if (hh < H0 || hh > H1) continue;
        svg += `<circle cx="${x(hh)}" cy="${ty(e.h)}" r="2.5" fill="#fff"/>
          <text x="${x(hh)}" y="${e.pm ? ty(e.h) - 4 : ty(e.h) + 9}" text-anchor="middle" font-size="8" fill="#eaf3fb">${e.pm ? "PM" : "BM"} ${fmtTime(e.when)}</text>`;
      }
    }
  }
  return svg + `</svg>
    <div class="legend"><span><i style="background:#fff"></i>Vent moyen</span><span><i style="background:#9db6cc"></i>Rafales</span>
    ${f.speed2?.length ? `<span><i style="background:#c38bff"></i>Autre modèle (ICON)</span>` : ""}
    <span><i style="background:#ffd23f"></i>Plage navigable</span>${tideH ? `<span><i style="background:#2fa3ff"></i>Hauteur d'eau</span>` : ""}</div>`;
}

// Relevés des balises OpenWindMap (Pioupiou…) proches du spot.
let liveCache = null;
async function liveStations() {
  if (liveCache && Date.now() - liveCache.t < 5 * 60000) return liveCache.data;
  const j = await (await fetch("https://api.openwindmap.org/v1/live/all")).json();
  liveCache = { t: Date.now(), data: j.data || [] };
  return liveCache.data;
}

async function renderLive(spot) {
  const box = () => document.getElementById("live");
  if (!box()) return;
  try {
    const all = await liveStations();
    const near = all
      .filter((s) => s.location?.latitude != null && s.measurements?.date && s.measurements.wind_speed_avg != null)
      .map((s) => ({ s, d: haversineKm(spot, { lat: s.location.latitude, lng: s.location.longitude }), age: (Date.now() - new Date(s.measurements.date)) / 60000 }))
      .filter((x) => x.d <= 40 && x.age <= 120)
      .sort((a, b) => a.d - b.d)
      .slice(0, 3);
    if (!box()) return;
    if (!near.length) { box().innerHTML = `<p class="note">Aucune balise active à moins de 40 km.</p>`; return; }
    box().innerHTML = near.map(({ s, d, age }) => {
      const m = s.measurements, avg = m.wind_speed_avg / 1.852, max = (m.wind_speed_max ?? m.wind_speed_avg) / 1.852;
      const sector = m.wind_heading != null ? DIR_LABELS[Math.round((m.wind_heading % 360) / 22.5) % 16] : "";
      return `<div class="live-item">
        <div><b>${esc(s.meta?.name || "Balise " + s.id)}</b><small>${d.toFixed(1)} km · il y a ${Math.round(age)} min</small></div>
        <div class="live-val">${m.wind_heading != null ? arrow(m.wind_heading) : ""} <b>${Math.round(avg)}</b><small> / ${Math.round(max)} nds</small> ${sector}</div>
      </div>`;
    }).join("") + `<p class="note">Balises OpenWindMap. La mesure peut différer du vent sur le spot (relief, altitude).</p>`;
  } catch {
    if (box()) box().innerHTML = `<p class="note">Relevés indisponibles (connexion ?).</p>`;
  }
}

async function shareSpot(spot) {
  const url = `${location.origin}${location.pathname}#/spot/${encodeURIComponent(spot.id)}`;
  try {
    if (navigator.share) await navigator.share({ title: spot.name, text: `${spot.name} – LaPoizWindApp`, url });
    else {
      await navigator.clipboard.writeText(url);
      showBanner("🔗 Lien copié dans le presse-papiers.");
      setTimeout(() => showBanner(""), 3000);
    }
  } catch { /* partage annulé */ }
}

function renderDetail(id) {
  const spot = state.spots.find((s) => s.id === id);
  if (!spot) { view.innerHTML = `<div class="empty">Spot introuvable.</div>`; return; }
  $("#title").textContent = spot.name;
  const trip = travelFor(spot);
  const webcam = spot.links?.webcam || spot.extraLinks?.find((l) => /webcam/i.test(`${l.title} ${l.url}`))?.url;
  const f = state.forecast?.[spot.id];
  const sum = daySummary(spot, state.day);
  const fav = state.favorites.has(spot.id);

  let rows = "";
  let current = null;
  if (f) {
    const day = f.days.find((d) => d.date === state.day);
    const sunrise = day ? +day.sunrise.slice(11, 13) : 7, sunset = day ? +day.sunset.slice(11, 13) : 20;
    const nowHour = new Date().getHours();
    for (const { i, hour } of hoursOfDay(f, state.day)) {
      if (hour < 6 || hour > 22) continue;
      const h = evalHour(spot, f, i);
      if (h.level === "none") continue;
      if (!current && (state.day !== localDateStr() ? hour >= 13 : hour >= nowHour)) current = h;
      const night = hour < sunrise || hour > sunset;
      const wv = f.wave?.[i];
      const wxh = weather(f.code?.[i], f.isDay?.[i]);
      rows += `<tr class="${night ? "night" : ""}">
        <td>${hour}h${wxh || f.temp?.[i] != null ? `<br><small class="wx-small" title="${wxh?.label || ""}">${wxh?.icon || ""} ${f.temp?.[i] != null ? Math.round(f.temp[i]) + "°" : ""}</small>` : ""}</td>
        <td>${Math.round(h.speed)}<small> / ${Math.round(h.gust)}</small>${h.sail && LEVELS[h.level].rank >= 1 ? `<br><small class="sail" title="Aile conseillée">🪁 ${sailText(h.sail)}</small>` : ""}</td>
        <td><span class="cell ${h.dirLevel}">${arrow(h.dir)} ${DIR_LABELS[h.sector]}</span></td>
        <td><span class="cell ${h.tide}">${h.tideH != null && spot.links?.tide ? h.tideH.toFixed(1) + " m" : "—"}</span></td>
        <td>${wv != null ? wv.toFixed(1) + " m" : "—"}${f.wavePeriod?.[i] ? `<small> ${Math.round(f.wavePeriod[i])}s</small>` : ""}</td>
        <td><span class="cell ${h.level}" title="${esc(h.reason)}">${LEVELS[h.level].label}</span></td>
      </tr>`;
    }
  }

  const extremes = f && spot.links?.tide ? tideExtremes(spot, f, state.day) : [];
  let sea = "";
  if (f) {
    const idx = hoursOfDay(f, state.day).map((x) => x.i);
    const sstVals = idx.map((i) => f.sst?.[i]).filter((v) => v != null);
    const waves = idx.filter((i) => { const hr = +f.time[i].slice(11, 13); return hr >= 8 && hr <= 20; })
      .map((i) => f.wave?.[i]).filter((v) => v != null);
    const parts = [];
    if (extremes.length) {
      parts.push(`<div class="tides">${extremes.map((e) => `<div class="tide ${e.pm ? "pm" : "bm"}">
        <b>${e.pm ? "Pleine mer" : "Basse mer"}</b><span>${fmtTime(e.when)}</span><span>${e.h.toFixed(1)} m</span>
        ${e.coef ? `<small>coef ≈ ${e.coef}</small>` : ""}</div>`).join("")}</div>`);
    }
    const facts = [];
    const dInfo = f.days.find((d) => d.date === state.day);
    const dWx = weather(dInfo?.code);
    if (dInfo?.tmax != null) facts.push(`<div class="fact"><small>Air${dWx ? ` · ${dWx.label}` : ""}</small><b>${dWx ? dWx.icon + " " : ""}${Math.round(dInfo.tmin)}° / ${Math.round(dInfo.tmax)}°</b></div>`);
    if (sstVals.length) facts.push(`<div class="fact"><small>Température de l'eau</small><b>${Math.round(sstVals.reduce((a, b) => a + b) / sstVals.length)} °C</b></div>`);
    if (waves.length) facts.push(`<div class="fact"><small>Vagues (8h–20h)</small><b>${Math.min(...waves).toFixed(1)} – ${Math.max(...waves).toFixed(1)} m</b></div>`);
    if (facts.length) parts.push(`<div class="facts">${facts.join("")}</div>`);
    if (parts.length) sea = `<div class="card"><h3>Météo, marée et mer</h3>${parts.join("")}
      ${extremes.length ? `<p class="note">Horaires et hauteurs estimés, calés sur maree.info (± 15 min, ± 0,2 m environ).</p>` : ""}</div>`;
  }

  const section = (title, html) => html ? `<div class="card"><h3>${title}</h3><div class="html">${sanitizeHtml(html)}</div></div>` : "";
  const linkNames = { windfinder: "Windfinder", windguru: "Windguru", meteofrance: "Météo-France", meteoconsult: "MeteoConsult",
    allosurf: "AlloSurf", merteo: "Merteo", waterTemp: "T° de l'eau", webcam: "Webcam", beacon: "Balise", tide: "Marées" };
  const links = Object.entries(spot.links || {}).map(([k, url]) =>
    `<a href="${esc(fixLink(url))}" target="_blank" rel="noopener">${linkNames[k] || k}</a>`).join("");
  const tideRanges = ["top", "ok", "warn", "ko"].filter((k) => spot.tide?.[k]?.length)
    .map((k) => `<span class="cell ${k}">${TIDE_LABELS[k]} ${spot.tide[k].map(([a, b]) => `${a}–${b} m`).join(", ")}</span>`).join(" ");

  view.innerHTML = `
    <div class="card">
      <div class="detail-top">
        ${windRose(spot, current)}
        <div>
          <div class="meta">${esc(spot.region || "")} ${stars(spot.rating)}</div>
          <p><span class="badge ${sum.level}">${LEVELS[sum.level].label}</span> ${sum.window ? `⏱ ${sum.window}` : ""}</p>
          ${LEVELS[sum.level].rank >= 1 && (sum.sails?.length || sum.reliability) ? `<p class="meta">${sum.sails?.length ? `🪁 Aile : ${sum.sails.join(" / ")} m²` : ""}
            ${sum.reliability ? `<span title="${RELIA[sum.reliability].help}"> · ${RELIA[sum.reliability].icon} ${RELIA[sum.reliability].label}</span>` : ""}</p>` : ""}
          <div class="html">${sanitizeHtml(spot.shortDesc)}</div>
          <button class="fav fav-detail ${fav ? "on" : ""}" data-fav="${esc(spot.id)}">${fav ? "★ Favori" : "☆ Ajouter aux favoris"}</button>
        </div>
      </div>
    </div>

    <div class="actions">
      ${hasCoords(spot) ? `<a class="btn" href="https://www.google.com/maps/dir/?api=1&destination=${spot.lat},${spot.lng}" target="_blank" rel="noopener">🧭 Itinéraire</a>` : ""}
      ${spot.links?.windguru ? `<a class="btn secondary" href="${esc(fixLink(spot.links.windguru))}" target="_blank" rel="noopener"><img src="icons/windguru.png" alt="" class="btn-logo">Windguru</a>` : ""}
      ${hasCoords(spot) ? `<button class="btn secondary" id="showOnMap">🗺️ Carte</button>` : ""}
      <button class="btn secondary" id="shareBtn">📤 Partager</button>
      ${webcam ? `<a class="btn secondary" href="${esc(webcam)}" target="_blank" rel="noopener">📷 Webcam</a>` : ""}
      ${gh.loggedIn ? `<a class="btn secondary" href="#/edit/${encodeURIComponent(spot.id)}">✏️ Modifier</a>` : ""}
    </div>

    ${f ? `<div class="card"><h3>La journée</h3>${dayChart(spot, f, state.day, extremes)}</div>` : ""}
    ${sea}
    ${hasCoords(spot) ? `<div class="card"><h3>📡 Vent mesuré maintenant</h3><div id="live"><p class="note">Recherche des balises proches…</p></div></div>` : ""}

    <div class="card">
      <h3>Prévisions heure par heure</h3>
      ${f ? `<table class="hours">
        <thead><tr><th>Heure</th><th>Vent nds<br><small>moy / raf.</small></th><th>Direction</th><th>Marée</th><th>Vagues</th><th>Global</th></tr></thead>
        <tbody>${rows}</tbody></table>
        ${spot.links?.tide ? `<p class="note">Hauteur d'eau estimée${spot.tideShift != null ? ", calée sur maree.info" : ""}. Vérifie sur maree.info avant d'y aller.</p>` : ""}`
        : `<p class="note">Prévisions indisponibles.</p>`}
    </div>

    <div class="card">
      <h3>Infos pratiques</h3>
      <div class="facts">
        <div class="fact"><small>Depuis ${esc(homeName())}</small><b>${trip?.km ? (trip.approx ? "≈ " : "") + trip.km + " km" : "—"}</b></div>
        <div class="fact"><small>Temps de trajet</small><b>${trip ? (trip.approx ? "≈ " : "") + fmtDuration(trip.min) : "—"}</b></div>
        <div class="fact"><small>Péage${isParisDefault() ? "" : " (depuis Paris)"}</small><b>${spot.toll != null ? spot.toll + " €" : "—"}</b></div>
        <div class="fact"><small>Foil</small><b>${spot.foil ? "Oui" : "—"}</b></div>
        <div class="fact"><small>Contrainte été</small><b>${spot.summerConstraint ? "Oui" : "Non"}</b></div>
        <div class="fact"><small>Coordonnées</small><b style="font-size:.8rem">${hasCoords(spot) ? `${spot.lat.toFixed(4)}, ${spot.lng.toFixed(4)}` : "—"}</b></div>
      </div>
      ${tideRanges ? `<p>Marée (hauteur d'eau) : ${tideRanges}</p>` : ""}
    </div>

    ${section("Description", spot.desc)}
    ${section("Orientation du vent", spot.orientationDesc)}
    ${section("Marée", spot.tideDesc)}
    ${section("Vagues", spot.waveDesc)}
    ${section("Foil", spot.foilDesc)}
    ${section("Contraintes en été", spot.summerDesc)}
    ${section("Accès", spot.access)}

    ${links ? `<div class="card"><h3>Liens météo</h3><div class="links">${links}</div></div>` : ""}
    ${spot.extraLinks?.length ? `<div class="card"><h3>Pour aller plus loin</h3>${spot.extraLinks.map((l) =>
      `<div class="extra-link"><a href="${esc(l.url)}" target="_blank" rel="noopener">${esc(l.title)}</a>${l.comment ? `<small>${esc(l.comment)}</small>` : ""}</div>`).join("")}</div>` : ""}
  `;
  $("#showOnMap")?.addEventListener("click", () => { state.mapFocus = spot.id; location.hash = "#/map"; });
  $("#shareBtn").addEventListener("click", () => shareSpot(spot));
  renderLive(spot);
}

// ---------- Rendu : réglages ----------

function renderSettings() {
  const s = state.settings;
  view.innerHTML = `
    <div class="card settings">
      <h3>👤 Mon profil</h3>
      <label for="homeQ">Point de départ (pour les distances et temps de trajet)</label>
      <div class="row">
        <input id="homeQ" type="search" placeholder="Ville ou adresse" value="${esc(s.home?.name || "")}">
        <button class="btn secondary small" id="homeSearch" style="flex:0 0 auto">🔍</button>
      </div>
      <button class="btn secondary" id="homeGps" style="margin-top:8px">📍 Utiliser ma position actuelle</button>
      <p class="note" id="homeNote">Actuellement : <b>${esc(homeName())}</b>${isParisDefault() ? " (temps de trajet et péages de l'Excel)" : " (temps de trajet calculés par OSRM)"}.</p>
      <div class="row">
        <div><label for="weight">Mon poids (kg)</label><input id="weight" type="number" min="30" max="150" value="${s.weight ?? ""}"></div>
        <div><label for="sails">Mes ailes (m²)</label><input id="sails" type="text" inputmode="decimal" value="${esc((s.sails || []).join(", "))}" placeholder="6, 9, 12"></div>
      </div>
      <p class="note">L'aile conseillée est estimée par la règle « surface ≈ 2,2 × poids / vent (nœuds) », puis arrondie à l'aile la plus proche dans ta liste. « 12+ » signifie que tu seras sous-toilé, « 6− » surtoilé.</p>
    </div>
    <div class="card settings">
      <h3>Plage de vent navigable</h3>
      <div class="row">
        <div><label for="wmin">Minimum (nœuds)</label><input id="wmin" type="number" min="0" max="60" value="${s.windMin}"></div>
        <div><label for="wmax">Maximum (nœuds)</label><input id="wmax" type="number" min="0" max="80" value="${s.windMax}"></div>
      </div>
      <p class="note">Un spot est jugé navigable si le vent est dans cette plage, que sa direction n'est pas « impossible » pour le spot et que la hauteur d'eau n'est pas KO.</p>
    </div>
    <div class="card">
      <h3>Données</h3>
      <p class="note">${state.spots.length} spots · prévisions ${state.fetchedAt ? "du " + new Date(state.fetchedAt).toLocaleString("fr-FR", { dateStyle: "short", timeStyle: "short" }) : "non chargées"}.</p>
      <p class="note">Vent et météo : Open-Meteo (modèle principal, comparé au modèle ICON pour la fiabilité). Marée, vagues et température de l'eau : Open-Meteo Marine, calées sur maree.info. Vent mesuré : balises OpenWindMap. Trajets : OSRM.</p>
      <button class="btn" id="forceRefresh">⟳ Recharger spots et prévisions</button>
    </div>
    <div class="card">
      <h3>Administration</h3>
      <p class="note">${gh.loggedIn ? `Connecté en tant que <b>${esc(gh.user)}</b>.` : "Réservé à l'administrateur : ajouter, modifier ou supprimer des spots, gérer les alertes."}</p>
      <a class="btn secondary" href="#/admin">${gh.loggedIn ? "⚙️ Gérer les spots et les alertes" : "🔐 Se connecter"}</a>
    </div>
    <div class="card">
      <h3>Installer l'app</h3>
      <p class="note">Sur Android (Chrome) : menu ⋮ puis « Ajouter à l'écran d'accueil » ou « Installer l'application ».</p>
    </div>`;
  const persist = () => store.set("settings", state.settings);
  const saveWind = () => {
    const min = Number($("#wmin").value), max = Number($("#wmax").value);
    if (Number.isFinite(min) && Number.isFinite(max) && min < max) {
      state.settings = { ...state.settings, windMin: min, windMax: max };
      persist();
    }
  };
  $("#wmin").addEventListener("change", saveWind);
  $("#wmax").addEventListener("change", saveWind);
  $("#weight").addEventListener("change", (e) => {
    const w = Number(e.target.value);
    if (w > 0) { state.settings = { ...state.settings, weight: w }; persist(); }
  });
  $("#sails").addEventListener("change", (e) => {
    const sails = e.target.value.split(/[;,\s]+/).map((x) => Number(x.replace(",", "."))).filter((x) => x > 0).sort((a, b) => a - b);
    if (sails.length) { state.settings = { ...state.settings, sails }; persist(); e.target.value = sails.join(", "); }
  });
  const setHome = async (home) => {
    state.settings = { ...state.settings, home };
    persist();
    $("#homeNote").textContent = "Calcul des temps de trajet…";
    await loadTravel();
    renderSettings();
  };
  const search = async () => {
    const q = $("#homeQ").value.trim();
    if (!q) return;
    $("#homeNote").textContent = "Recherche…";
    try {
      const r = await fetch(`https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&accept-language=fr&countrycodes=fr,be,ch,lu&q=${encodeURIComponent(q)}`);
      const [hit] = await r.json();
      if (!hit) { $("#homeNote").textContent = "Lieu introuvable."; return; }
      await setHome({ name: hit.name || q, lat: Number(hit.lat), lng: Number(hit.lon) });
    } catch { $("#homeNote").textContent = "Recherche impossible (connexion ?)."; }
  };
  $("#homeSearch").addEventListener("click", search);
  $("#homeQ").addEventListener("keydown", (e) => { if (e.key === "Enter") search(); });
  $("#homeGps").addEventListener("click", async () => {
    await locate();
    if (state.position) await setHome({ name: "ma position", ...state.position });
  });
  $("#forceRefresh").addEventListener("click", async () => { await loadSpots(); await loadForecast(true); render(); });
}

// ---------- Routeur ----------

function render() {
  if (state.map) { state.map.remove(); state.map = null; }
  view.classList.remove("map-mode");
  const hash = location.hash || "#/";
  const [, route, param, param2] = hash.split("/");
  if (route === "spot" && /^\d{4}-\d\d-\d\d$/.test(param2 || "")) { state.day = param2; state.dayChosen = true; }
  const tab = route === "map" ? "map" : route === "week" ? "week" : route === "favorites" ? "favorites" : ["settings", "admin", "edit", "new"].includes(route) ? "settings" : route === "spot" ? "" : "list";
  document.querySelectorAll(".tabbar a").forEach((a) => a.classList.toggle("active", a.dataset.tab === tab));
  $("#backBtn").hidden = !["spot", "edit", "new", "admin"].includes(route);
  $("#title").textContent = "LaPoizWindApp";
  $("#days").hidden = ["settings", "admin", "edit", "new", "week"].includes(route);
  renderDays();

  if (route === "map") renderMap();
  else if (route === "week") renderWeek();
  else if (route === "favorites") renderList(true);
  else if (route === "settings") renderSettings();
  else if (route === "admin") renderAdmin();
  else if (route === "edit" || route === "new") { renderEditor(route === "edit" ? decodeURIComponent(param || "") : null); view.scrollTop = 0; }
  else if (route === "spot") { renderDetail(decodeURIComponent(param || "")); view.scrollTop = 0; }
  else renderList(false);
}

window.addEventListener("hashchange", render);
$("#backBtn").addEventListener("click", () => (history.length > 1 ? history.back() : (location.hash = "#/")));
$("#refreshBtn").addEventListener("click", async () => { await loadForecast(true); render(); });

async function init() {
  initAdmin({
    state, view, esc, $, showBanner,
    setTitle: (t) => { $("#title").textContent = t; },
    reload: async () => { await loadSpots(); location.hash = "#/admin"; render(); loadForecast().then(render); },
    afterSave: async (data) => {
      state.spots = data.spots;
      store.set("spots", data.spots);
      loadForecast().then(render);
    },
  });
  await loadSpots();
  render();
  await loadTravel();
  await loadForecast();
  render();
  if ("serviceWorker" in navigator) {
    const hadController = !!navigator.serviceWorker.controller;
    let reloading = false;
    navigator.serviceWorker.addEventListener("controllerchange", () => {
      // Nouvelle version installée : on recharge une fois (sauf à la toute première installation).
      if (!hadController || reloading || location.hash.startsWith("#/edit") || location.hash === "#/new") return;
      reloading = true;
      location.reload();
    });
    navigator.serviceWorker.register("sw.js").then((reg) => {
      document.addEventListener("visibilitychange", () => { if (!document.hidden) reg.update().catch(() => {}); });
    }).catch(() => {});
  }
}

init();
