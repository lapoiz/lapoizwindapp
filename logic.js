// Logique de calcul partagée par l'app (navigateur) et le script d'alertes (Node).

export const DIR_LABELS = ["N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE", "S", "SSO", "SO", "OSO", "O", "ONO", "NO", "NNO"];
export const LEVELS = {
  top: { label: "Top", rank: 3 },
  ok: { label: "Bon", rank: 2 },
  warn: { label: "Moyen", rank: 1 },
  nowind: { label: "Pas assez de vent", rank: 0 },
  ko: { label: "Impossible", rank: 0 },
  none: { label: "Pas de données", rank: -1 },
};
export const DIR_SCORE = { "-1": "ko", 0: "warn", 1: "ok", 2: "top" };

export const hasCoords = (s) => typeof s.lat === "number" && typeof s.lng === "number";
const asArray = (x) => (Array.isArray(x) ? x : [x]);

export function localDateStr(d = new Date()) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

// ---------- Prévisions ----------

async function getJson(url, optional = false) {
  try {
    const r = await fetch(url);
    if (!r.ok) throw new Error(`${r.status} ${url}`);
    return await r.json();
  } catch (e) {
    if (optional) return null;
    throw e;
  }
}

// Vent (modèle principal + ICON pour comparaison), météo, marée et mer pour une liste de spots.
export async function fetchForecast(spots) {
  spots = spots.filter(hasCoords);
  if (!spots.length) return {};
  const lat = spots.map((s) => s.lat).join(","), lng = spots.map((s) => s.lng).join(",");
  const common = `latitude=${lat}&longitude=${lng}&timezone=Europe%2FParis&forecast_days=7`;
  const [wind, alt, marine] = await Promise.all([
    getJson(`https://api.open-meteo.com/v1/forecast?${common}&hourly=wind_speed_10m,wind_direction_10m,wind_gusts_10m,temperature_2m,weather_code,is_day&daily=sunrise,sunset,weather_code,temperature_2m_min,temperature_2m_max&wind_speed_unit=kn`),
    getJson(`https://api.open-meteo.com/v1/forecast?${common}&hourly=wind_speed_10m,wind_direction_10m&models=icon_seamless&wind_speed_unit=kn`, true),
    getJson(`https://marine-api.open-meteo.com/v1/marine?${common}&hourly=sea_level_height_msl,wave_height,wave_period,sea_surface_temperature`, true),
  ]);
  const windArr = asArray(wind), altArr = alt ? asArray(alt) : [], marineArr = marine ? asArray(marine) : [];
  const data = {};
  spots.forEach((s, i) => {
    const w = windArr[i], a = altArr[i], m = marineArr[i];
    if (!w) return;
    data[s.id] = {
      time: w.hourly.time,
      speed: w.hourly.wind_speed_10m,
      gust: w.hourly.wind_gusts_10m,
      dir: w.hourly.wind_direction_10m,
      speed2: a?.hourly?.wind_speed_10m ?? [],
      dir2: a?.hourly?.wind_direction_10m ?? [],
      temp: w.hourly.temperature_2m ?? [],
      code: w.hourly.weather_code ?? [],
      isDay: w.hourly.is_day ?? [],
      msl: m?.hourly?.sea_level_height_msl ?? [],
      wave: m?.hourly?.wave_height ?? [],
      wavePeriod: m?.hourly?.wave_period ?? [],
      sst: m?.hourly?.sea_surface_temperature ?? [],
      days: w.daily.time.map((d, j) => ({
        date: d, sunrise: w.daily.sunrise[j], sunset: w.daily.sunset[j],
        code: w.daily.weather_code?.[j], tmin: w.daily.temperature_2m_min?.[j], tmax: w.daily.temperature_2m_max?.[j],
      })),
    };
  });
  return data;
}

// ---------- Marée ----------

// Hauteur d'eau calée sur maree.info : échelle × niveau Open-Meteo (décalé dans le temps) + z0.
function mslAt(f, x) {
  const i = Math.floor(x), t = x - i;
  const a = f.msl?.[i], b = f.msl?.[i + 1];
  if (a == null) return null;
  if (t === 0) return a;
  return b == null ? null : a + (b - a) * t;
}

export function tideHeightAt(spot, f, x) {
  const v = mslAt(f, x - (spot.tideShift || 0) / 60);
  return v == null ? null : (spot.tideScale ?? 1) * v + (spot.z0 || 0);
}

// Pleines et basses mers du jour (interpolation parabolique autour des extrêmes horaires).
export function tideExtremes(spot, f, date) {
  const y = f.msl || [], out = [];
  const shiftH = (spot.tideShift || 0) / 60;
  for (let i = 1; i < y.length - 1; i++) {
    const a = y[i - 1], b = y[i], c = y[i + 1];
    if (a == null || b == null || c == null) continue;
    const pm = b >= a && b > c;
    if (!pm && !(b <= a && b < c)) continue;
    const den = a - 2 * b + c;
    const off = den ? 0.5 * (a - c) / den : 0;
    const when = new Date(new Date(f.time[i]).getTime() + (off + shiftH) * 3600000);
    if (localDateStr(when) !== date) continue;
    const h = (spot.tideScale ?? 1) * (b - 0.25 * (a - c) * off) + (spot.z0 || 0);
    const coef = pm && spot.tideUnit ? Math.round(100 * (h - (spot.z0 || 0)) / spot.tideUnit) : null;
    out.push({ pm, when, h, coef });
  }
  return out;
}

function tideClass(spot, height) {
  const t = spot.tide || {};
  const kinds = ["top", "ok", "warn", "ko"];
  if (height == null || !kinds.some((k) => t[k]?.length)) return "none";
  for (const k of kinds) {
    if ((t[k] || []).some(([a, b]) => height >= a && height <= b)) return k;
  }
  return "warn";
}

// ---------- Conditions ----------

const angleDiff = (a, b) => { const d = Math.abs(a - b) % 360; return d > 180 ? 360 - d : d; };

// Accord entre le modèle principal et ICON : "good", "medium" ou "low".
export function agreement(f, i) {
  const s1 = f.speed[i], s2 = f.speed2?.[i], d1 = f.dir[i], d2 = f.dir2?.[i];
  if (s1 == null || s2 == null || d1 == null || d2 == null) return null;
  const ds = Math.abs(s1 - s2), dd = Math.max(s1, s2) < 6 ? 0 : angleDiff(d1, d2);
  if (ds <= 4 && dd <= 30) return "good";
  if (ds <= 8 && dd <= 60) return "medium";
  return "low";
}

// Aile conseillée. Avec un quiver détaillé : l'aile dont la plage de vent contient le vent
// (la plus centrée si plusieurs). Sinon : surface idéale ≈ 2,2 × poids (kg) / vent (nœuds).
export function sailFor(speed, settings) {
  if (!speed) return null;
  const kites = (settings.kites || []).filter((k) => k.size > 0 && Number.isFinite(k.windMin) && k.windMax > k.windMin);
  if (kites.length) {
    const center = (k) => (k.windMin + k.windMax) / 2;
    const inRange = kites.filter((k) => speed >= k.windMin && speed <= k.windMax);
    if (inRange.length) {
      const kite = inRange.reduce((b, k) => (Math.abs(center(k) - speed) < Math.abs(center(b) - speed) ? k : b));
      return { size: kite.size, kite, note: "" };
    }
    const dist = (k) => (speed < k.windMin ? k.windMin - speed : speed - k.windMax);
    const kite = kites.reduce((b, k) => (dist(k) < dist(b) || (dist(k) === dist(b) && (speed < k.windMin ? k.size > b.size : k.size < b.size)) ? k : b));
    return { size: kite.size, kite, note: speed < kite.windMin ? "under" : "over" };
  }
  const sails = [...(settings.sails || [])].sort((a, b) => a - b);
  if (!sails.length || !settings.weight) return null;
  const ideal = (2.2 * settings.weight) / speed;
  const size = sails.reduce((best, s) => (Math.abs(s - ideal) < Math.abs(best - ideal) ? s : best), sails[0]);
  let note = "";
  if (ideal > sails[sails.length - 1] * 1.2) note = "under";
  else if (ideal < sails[0] * 0.8) note = "over";
  return { size, ideal, note };
}

export function evalHour(spot, f, i, settings) {
  const speed = f.speed[i] == null ? null : Math.round(f.speed[i]);
  const gust = f.gust[i] == null ? null : Math.round(f.gust[i]);
  const dir = f.dir[i];
  const th = tideHeightAt(spot, f, i);
  const tideH = th == null ? null : Math.round(th * 10) / 10;
  const tide = tideClass(spot, tideH);
  if (speed == null || dir == null) return { level: "none", tide, tideH };
  const sector = Math.round((dir % 360) / 22.5) % 16;
  const dirLevel = DIR_SCORE[spot.dirs?.[sector] ?? 0];
  const { windMin, windMax } = settings;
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
  return { level, reason, speed, gust, dir, sector, dirLevel, tide, tideH, agree: agreement(f, i), sail: sailFor(speed, settings) };
}

export function hoursOfDay(f, date) {
  const out = [];
  f.time.forEach((t, i) => { if (t.startsWith(date)) out.push({ i, hour: +t.slice(11, 13) }); });
  return out;
}

export function daySummary(spot, f, date, settings) {
  if (!f) return { level: "none", hours: [], good: 0 };
  const day = f.days.find((d) => d.date === date);
  const sunrise = day ? +day.sunrise.slice(11, 13) : 7;
  const sunset = day ? +day.sunset.slice(11, 13) : 20;
  const hours = hoursOfDay(f, date)
    .filter(({ hour }) => hour >= sunrise && hour <= sunset)
    .map(({ i, hour }) => ({ hour, ...evalHour(spot, f, i, settings) }));
  if (!hours.length) return { level: "none", hours, good: 0 };

  let best = hours[0];
  for (const h of hours) if (LEVELS[h.level].rank > LEVELS[best.level].rank) best = h;
  const good = hours.filter((h) => LEVELS[h.level].rank >= 2).length;

  // Plus longue fenêtre consécutive au meilleur niveau atteint (au moins "Moyen").
  let win = null;
  const minRank = Math.max(1, Math.min(2, LEVELS[best.level].rank));
  let start = null;
  hours.forEach((h, idx) => {
    const okH = LEVELS[h.level].rank >= minRank;
    if (okH && start === null) start = idx;
    if ((!okH || idx === hours.length - 1) && start !== null) {
      const end = okH ? idx : idx - 1;
      if (!win || end - start > win[1] - win[0]) win = [start, end];
      start = null;
    }
  });
  const speeds = hours.map((h) => h.speed).filter((v) => v != null);
  const maxSpeed = speeds.length ? Math.max(...speeds) : 0;
  const minSpeed = speeds.length ? Math.min(...speeds) : 0;
  let level = best.level;
  if (LEVELS[level].rank === 0) level = hours.some((h) => h.level === "ko") ? "ko" : "nowind";

  // Aile et fiabilité sur la fenêtre retenue.
  const winHours = win ? hours.slice(win[0], win[1] + 1) : [];
  const sails = [...new Set(winHours.map((h) => h.sail?.size).filter(Boolean))].sort((a, b) => a - b);
  const agrees = winHours.map((h) => h.agree).filter(Boolean);
  const reliability = !agrees.length ? null
    : agrees.filter((a) => a === "good").length / agrees.length >= 0.6 ? "good"
      : agrees.filter((a) => a === "low").length / agrees.length >= 0.4 ? "low" : "medium";
  const winSpeeds = winHours.map((h) => h.speed).filter((v) => v != null);
  return {
    level, hours, good, maxSpeed, minSpeed, sails, reliability,
    winMin: winSpeeds.length ? Math.min(...winSpeeds) : minSpeed,
    winMax: winSpeeds.length ? Math.max(...winSpeeds) : maxSpeed,
    window: win && LEVELS[best.level].rank >= 1 ? `${hours[win[0]].hour}h–${hours[win[1]].hour + 1}h` : null,
  };
}

// Code météo WMO (Open-Meteo) → icône et libellé.
export function weather(code, isDay = 1) {
  if (code == null) return null;
  const night = isDay === 0;
  if (code === 0) return { icon: night ? "🌙" : "☀️", label: "Ciel dégagé" };
  if (code === 1) return { icon: night ? "🌙" : "🌤️", label: "Plutôt ensoleillé" };
  if (code === 2) return { icon: night ? "☁️" : "⛅", label: "Partiellement nuageux" };
  if (code === 3) return { icon: "☁️", label: "Couvert" };
  if (code === 45 || code === 48) return { icon: "🌫️", label: "Brouillard" };
  if (code >= 51 && code <= 57) return { icon: "🌦️", label: "Bruine" };
  if (code >= 61 && code <= 67) return { icon: "🌧️", label: code >= 65 ? "Forte pluie" : "Pluie" };
  if (code >= 71 && code <= 77) return { icon: "🌨️", label: "Neige" };
  if (code >= 80 && code <= 82) return { icon: "🌦️", label: "Averses" };
  if (code === 85 || code === 86) return { icon: "🌨️", label: "Averses de neige" };
  if (code >= 95) return { icon: "⛈️", label: "Orage" };
  return null;
}
