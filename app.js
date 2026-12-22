import { gh } from "./github.js";
import { initAdmin, renderAdmin, renderEditor } from "./admin.js";

const CFG = window.APP_CONFIG;
const DIR_LABELS = ["N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE", "S", "SSO", "SO", "OSO", "O", "ONO", "NO", "NNO"];
const LEVELS = {
  top: { label: "Top", rank: 3 },
  ok: { label: "Bon", rank: 2 },
  warn: { label: "Moyen", rank: 1 },
  nowind: { label: "Pas assez de vent", rank: 0 },
  ko: { label: "Impossible", rank: 0 },
  none: { label: "Pas de données", rank: -1 },
};
const TIDE_LABELS = { top: "Top", ok: "OK", warn: "Attention", ko: "KO", none: "—" };
const DIR_SCORE = { "-1": "ko", 0: "warn", 1: "ok", 2: "top" };
const DIR_NAMES = { "-1": "Impossible", 0: "Déconseillé", 1: "OK", 2: "Top" };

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
  settings: { windMin: CFG.windMin, windMax: CFG.windMax, ...store.get("settings", {}) },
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

function localDateStr(d = new Date()) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function showBanner(msg) {
  const b = $("#banner");
  b.hidden = !msg;
  b.textContent = msg || "";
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
  return state.spots.filter(hasCoords).map((s) => `${s.id}:${s.lat},${s.lng}`).join("|");
}

const hasCoords = (s) => typeof s.lat === "number" && typeof s.lng === "number";
const asArray = (x) => (Array.isArray(x) ? x : [x]);

async function loadForecast(force = false) {
  const key = forecastKey();
  const cached = store.get("forecast", null);
  const fresh = cached && cached.key === key && Date.now() - cached.fetchedAt < CFG.forecastTtlMinutes * 60000;
  if (cached && cached.key === key) {
    state.forecast = cached.data;
    state.fetchedAt = cached.fetchedAt;
  }
  if (fresh && !force) return;

  const spots = state.spots.filter(hasCoords);
  if (!spots.length) return;
  const lat = spots.map((s) => s.lat).join(","), lng = spots.map((s) => s.lng).join(",");
  const common = `latitude=${lat}&longitude=${lng}&timezone=Europe%2FParis&forecast_days=7`;
  $("#refreshBtn").classList.add("spin");
  try {
    const [wind, marine] = await Promise.all([
      fetch(`https://api.open-meteo.com/v1/forecast?${common}&hourly=wind_speed_10m,wind_direction_10m,wind_gusts_10m&daily=sunrise,sunset&wind_speed_unit=kn`).then((r) => {
        if (!r.ok) throw new Error("vent " + r.status);
        return r.json();
      }),
      fetch(`https://marine-api.open-meteo.com/v1/marine?${common}&hourly=sea_level_height_msl`)
        .then((r) => (r.ok ? r.json() : null))
        .catch(() => null),
    ]);
    const windArr = asArray(wind), marineArr = marine ? asArray(marine) : [];
    const data = {};
    spots.forEach((s, i) => {
      const w = windArr[i], m = marineArr[i];
      if (!w) return;
      data[s.id] = {
        time: w.hourly.time,
        speed: w.hourly.wind_speed_10m,
        gust: w.hourly.wind_gusts_10m,
        dir: w.hourly.wind_direction_10m,
        msl: m?.hourly?.sea_level_height_msl ?? [],
        days: w.daily.time.map((d, j) => ({ date: d, sunrise: w.daily.sunrise[j], sunset: w.daily.sunset[j] })),
      };
    });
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

// ---------- Calcul des conditions ----------

function tideClass(spot, height) {
  const t = spot.tide || {};
  const kinds = ["top", "ok", "warn", "ko"];
  if (height == null || !kinds.some((k) => t[k]?.length)) return "none";
  for (const k of kinds) {
    if ((t[k] || []).some(([a, b]) => height >= a && height <= b)) return k;
  }
  return "warn";
}

function evalHour(spot, f, i) {
  const speed = f.speed[i] == null ? null : Math.round(f.speed[i]);
  const gust = f.gust[i] == null ? null : Math.round(f.gust[i]);
  const dir = f.dir[i];
  const msl = f.msl?.[i];
  const tideH = msl == null ? null : Math.round((msl + (spot.z0 || 0)) * 10) / 10;
  const tide = tideClass(spot, tideH);
  if (speed == null || dir == null) return { level: "none", tide, tideH };
  const sector = Math.round((dir % 360) / 22.5) % 16;
  const dirLevel = DIR_SCORE[spot.dirs?.[sector] ?? 0];
  const { windMin, windMax } = state.settings;
  let level, reason = "";
  if (speed < windMin) { level = "nowind"; reason = "Pas assez de vent"; }
  else if (dirLevel === "ko") { level = "ko"; reason = `Orientation ${DIR_LABELS[sector]} impossible`; }
  else if (speed > windMax) { level = "ko"; reason = "Trop de vent"; }
  else if (tide === "ko") { level = "ko"; reason = "Marée défavorable"; }
  else {
    level = dirLevel;
    if (tide === "warn" && LEVELS[level].rank > 1) { level = "warn"; reason = "Marée à surveiller"; }
    if (gust > windMax && LEVELS[level].rank > 1) { level = "warn"; reason = "Rafales fortes"; }
  }
  return { level, reason, speed, gust, dir, sector, dirLevel, tide, tideH };
}

function hoursOfDay(f, date) {
  const out = [];
  f.time.forEach((t, i) => { if (t.startsWith(date)) out.push({ i, hour: +t.slice(11, 13) }); });
  return out;
}

function daySummary(spot, date) {
  const f = state.forecast?.[spot.id];
  if (!f) return { level: "none", hours: [], good: 0 };
  const day = f.days.find((d) => d.date === date);
  const sunrise = day ? +day.sunrise.slice(11, 13) : 7;
  const sunset = day ? +day.sunset.slice(11, 13) : 20;
  const hours = hoursOfDay(f, date)
    .filter(({ hour }) => hour >= sunrise && hour <= sunset)
    .map(({ i, hour }) => ({ hour, ...evalHour(spot, f, i) }));
  if (!hours.length) return { level: "none", hours, good: 0 };

  let best = hours[0];
  for (const h of hours) if (LEVELS[h.level].rank > LEVELS[best.level].rank) best = h;
  const good = hours.filter((h) => LEVELS[h.level].rank >= 2).length;

  // Plus longue fenêtre consécutive au meilleur niveau atteint (au moins "Moyen").
  let window = null;
  const minRank = Math.max(1, Math.min(2, LEVELS[best.level].rank));
  let start = null;
  hours.forEach((h, idx) => {
    const okH = LEVELS[h.level].rank >= minRank;
    if (okH && start === null) start = idx;
    if ((!okH || idx === hours.length - 1) && start !== null) {
      const end = okH ? idx : idx - 1;
      if (!window || end - start > window[1] - window[0]) window = [start, end];
      start = null;
    }
  });
  const speeds = hours.map((h) => h.speed).filter((v) => v != null);
  const maxSpeed = speeds.length ? Math.max(...speeds) : 0;
  const minSpeed = speeds.length ? Math.min(...speeds) : 0;
  let level = best.level;
  if (LEVELS[level].rank === 0) level = hours.some((h) => h.level === "ko") ? "ko" : "nowind";
  return {
    level, hours, good, maxSpeed, minSpeed,
    window: window && LEVELS[best.level].rank >= 1 ? `${hours[window[0]].hour}h–${hours[window[1]].hour + 1}h` : null,
  };
}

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
  if (!state.day || !future.includes(state.day)) state.day = future[0] || days[0];
  $("#days").innerHTML = future.map((d, i) =>
    `<button data-day="${d}" class="${d === state.day ? "active" : ""}">${esc(dayLabel(d, i))}</button>`).join("");
}

$("#days").addEventListener("click", (e) => {
  const b = e.target.closest("button[data-day]");
  if (!b) return;
  state.day = b.dataset.day;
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
    paris: (a, b) => (a.spot.timeMin ?? 1e9) - (b.spot.timeMin ?? 1e9),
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
  const info = [spot.region, stars(spot.rating), dist != null ? `${Math.round(dist)} km` : spot.timeMin ? `${fmtDuration(spot.timeMin)} de Paris` : ""]
    .filter(Boolean).join(" · ");
  const details = sum.level === "none" ? "" :
    `${sum.window ? `<span>⏱ ${sum.window}</span>` : ""}<span title="Vent moyen en journée">💨 min ${Math.round(sum.minSpeed)} · max ${Math.round(sum.maxSpeed)} nds</span>`;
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
          ${[["best", "Conditions"], ["near", "Plus proches (GPS)"], ["paris", "Proches de Paris"], ["rating", "Note"], ["name", "Nom"]]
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
  view.innerHTML = `<div id="map"></div>`;
  const map = L.map("map", { zoomControl: true });
  state.map = map;
  L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
    maxZoom: 18, attribution: "© OpenStreetMap",
  }).addTo(map);
  const pts = [];
  for (const spot of state.spots.filter(hasCoords)) {
    const sum = daySummary(spot, state.day);
    const m = L.circleMarker([spot.lat, spot.lng], {
      radius: 10, color: "#fff", weight: 2, fillColor: LEVEL_COLORS[sum.level], fillOpacity: 0.95,
    }).addTo(map);
    m.bindPopup(`<b>${esc(spot.name)}</b><br>${LEVELS[sum.level].label}${sum.window ? ` · ${sum.window}` : ""}
      <br><a class="btn" href="#/spot/${encodeURIComponent(spot.id)}">Voir le spot</a>`);
    pts.push([spot.lat, spot.lng]);
  }
  const focus = state.mapFocus && state.spots.find((s) => s.id === state.mapFocus);
  if (focus && hasCoords(focus)) map.setView([focus.lat, focus.lng], 12);
  else if (pts.length) map.fitBounds(pts, { padding: [30, 30] });
  else map.setView([46.6, 2.4], 5);
  state.mapFocus = null;
  if (state.position) L.circleMarker([state.position.lat, state.position.lng], { radius: 7, color: "#2fa3ff", fillOpacity: 1 }).addTo(map);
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

function renderDetail(id) {
  const spot = state.spots.find((s) => s.id === id);
  if (!spot) { view.innerHTML = `<div class="empty">Spot introuvable.</div>`; return; }
  $("#title").textContent = spot.name;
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
      rows += `<tr class="${night ? "night" : ""}">
        <td>${hour}h</td>
        <td>${Math.round(h.speed)}<small> / ${Math.round(h.gust)}</small></td>
        <td><span class="cell ${h.dirLevel}">${arrow(h.dir)} ${DIR_LABELS[h.sector]}</span></td>
        <td><span class="cell ${h.tide}">${h.tideH != null ? h.tideH.toFixed(1) + " m" : "—"}</span></td>
        <td><span class="cell ${h.level}" title="${esc(h.reason)}">${LEVELS[h.level].label}</span></td>
      </tr>`;
    }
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
          <div class="html">${sanitizeHtml(spot.shortDesc)}</div>
          <button class="fav fav-detail ${fav ? "on" : ""}" data-fav="${esc(spot.id)}">${fav ? "★ Favori" : "☆ Ajouter aux favoris"}</button>
        </div>
      </div>
    </div>

    <div class="actions">
      ${hasCoords(spot) ? `<a class="btn" href="https://www.google.com/maps/dir/?api=1&destination=${spot.lat},${spot.lng}" target="_blank" rel="noopener">🧭 Itinéraire</a>` : ""}
      ${spot.links?.windguru ? `<a class="btn secondary" href="${esc(fixLink(spot.links.windguru))}" target="_blank" rel="noopener"><img src="icons/windguru.png" alt="" class="btn-logo">Windguru</a>` : ""}
      ${hasCoords(spot) ? `<button class="btn secondary" id="showOnMap">🗺️ Carte</button>` : ""}
      ${gh.loggedIn ? `<a class="btn secondary" href="#/edit/${encodeURIComponent(spot.id)}">✏️ Modifier</a>` : ""}
    </div>

    <div class="card">
      <h3>Prévisions heure par heure</h3>
      ${f ? `<table class="hours">
        <thead><tr><th>Heure</th><th>Vent nds<br><small>moy / raf.</small></th><th>Direction</th><th>Hauteur d'eau</th><th>Global</th></tr></thead>
        <tbody>${rows}</tbody></table>
        <p class="note">Hauteur d'eau estimée (niveau moyen + ${spot.z0} m). Vérifie sur maree.info avant d'y aller.</p>`
        : `<p class="note">Prévisions indisponibles.</p>`}
    </div>

    <div class="card">
      <h3>Infos pratiques</h3>
      <div class="facts">
        <div class="fact"><small>Depuis Paris</small><b>${spot.distKm ? spot.distKm + " km" : "—"}</b></div>
        <div class="fact"><small>Temps de trajet</small><b>${fmtDuration(spot.timeMin)}</b></div>
        <div class="fact"><small>Péage</small><b>${spot.toll != null ? spot.toll + " €" : "—"}</b></div>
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
}

// ---------- Rendu : réglages ----------

function renderSettings() {
  const s = state.settings;
  view.innerHTML = `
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
      <p class="note">Vent : Open-Meteo. Hauteur d'eau : Open-Meteo Marine (estimation, à confirmer sur maree.info).</p>
      <button class="btn" id="forceRefresh">⟳ Recharger spots et prévisions</button>
    </div>
    <div class="card">
      <h3>Administration</h3>
      <p class="note">${gh.loggedIn ? `Connecté en tant que <b>${esc(gh.user)}</b>.` : "Réservé à l'administrateur : ajouter, modifier ou supprimer des spots."}</p>
      <a class="btn secondary" href="#/admin">${gh.loggedIn ? "⚙️ Gérer les spots" : "🔐 Se connecter"}</a>
    </div>
    <div class="card">
      <h3>Installer l'app</h3>
      <p class="note">Sur Android (Chrome) : menu ⋮ puis « Ajouter à l'écran d'accueil » ou « Installer l'application ».</p>
    </div>`;
  const save = () => {
    const min = Number($("#wmin").value), max = Number($("#wmax").value);
    if (Number.isFinite(min) && Number.isFinite(max) && min < max) {
      state.settings = { windMin: min, windMax: max };
      store.set("settings", state.settings);
    }
  };
  $("#wmin").addEventListener("change", save);
  $("#wmax").addEventListener("change", save);
  $("#forceRefresh").addEventListener("click", async () => { await loadSpots(); await loadForecast(true); render(); });
}

// ---------- Routeur ----------

function render() {
  if (state.map) { state.map.remove(); state.map = null; }
  view.classList.remove("map-mode");
  const hash = location.hash || "#/";
  const [, route, param] = hash.split("/");
  const tab = route === "map" ? "map" : route === "favorites" ? "favorites" : ["settings", "admin", "edit", "new"].includes(route) ? "settings" : route === "spot" ? "" : "list";
  document.querySelectorAll(".tabbar a").forEach((a) => a.classList.toggle("active", a.dataset.tab === tab));
  $("#backBtn").hidden = !["spot", "edit", "new", "admin"].includes(route);
  $("#title").textContent = "LaPoizWindApp";
  $("#days").hidden = ["settings", "admin", "edit", "new"].includes(route);
  renderDays();

  if (route === "map") renderMap();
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
