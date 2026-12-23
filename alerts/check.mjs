// Alertes LaPoizWindApp : envoie une notification ntfy quand un spot suivi devient navigable.
// Lancé par .github/workflows/alerts.yml (le matin pour aujourd'hui, le soir pour les jours suivants).
// Test local : node alerts/check.mjs --dry-run [--evening]
import { readFile } from "node:fs/promises";
import { fetchForecast, daySummary, LEVELS, localDateStr, weather } from "../logic.js";

const APP_URL = "https://lapoiz.github.io/lapoizwindapp/";
const root = new URL("../", import.meta.url);
const dryRun = process.argv.includes("--dry-run");
const evening = process.argv.includes("--evening") || new Date().getHours() >= 12;

const readJson = async (path) => JSON.parse((await readFile(new URL(path, root), "utf8")).replace(/^\uFEFF/, ""));
const config = await readJson("alerts/config.json");
if (!config.enabled || !config.topic) {
  console.log("Alertes désactivées ou sans sujet ntfy : rien à faire.");
  process.exit(0);
}
const { spots } = await readJson("data/spots.json");
const watched = spots.filter((s) => config.spots.includes(s.id));
if (!watched.length) {
  console.log("Aucun spot suivi.");
  process.exit(0);
}

const forecast = await fetchForecast(watched);
const today = localDateStr();
const allDays = Object.values(forecast)[0]?.days.map((d) => d.date) ?? [];
// Matin : aujourd'hui. Soir : les jours suivants.
const days = evening
  ? allDays.filter((d) => d > today).slice(0, config.daysAhead)
  : allDays.filter((d) => d === today);
const minRank = LEVELS[config.minLevel]?.rank ?? 2;
const nowHour = new Date().getHours();

const hits = [];
for (const spot of watched) {
  for (const d of days) {
    const sum = daySummary(spot, forecast[spot.id], d, config.settings);
    const goodHours = sum.hours.filter((h) => LEVELS[h.level].rank >= minRank && (d !== today || h.hour >= nowHour));
    if (LEVELS[sum.level].rank < minRank || goodHours.length < config.minHours) continue;
    const info = forecast[spot.id].days.find((x) => x.date === d);
    hits.push({ spot, d, sum, wx: weather(info?.code), tmax: info?.tmax });
  }
}

if (!hits.length) {
  console.log(`Aucun créneau (${days.join(", ") || "aucun jour"}).`);
  process.exit(0);
}

hits.sort((a, b) => a.d.localeCompare(b.d) || LEVELS[b.sum.level].rank - LEVELS[a.sum.level].rank || b.sum.good - a.sum.good);
const dayName = (d) => {
  if (d === today) return "Aujourd'hui";
  const s = new Date(d + "T12:00").toLocaleDateString("fr-FR", { weekday: "long", day: "numeric" });
  return s.charAt(0).toUpperCase() + s.slice(1);
};
const lines = hits.map(({ spot, d, sum, wx, tmax }) =>
  `${dayName(d)} · ${spot.name} : ${LEVELS[sum.level].label} ${sum.window ?? ""}, ${sum.winMin}–${sum.winMax} nds`
  + `${sum.sails?.length ? `, aile ${sum.sails.join("/")} m²` : ""}${wx ? `, ${wx.icon} ${Math.round(tmax)}°` : ""}`
  + `${sum.reliability === "low" ? " (prévision incertaine)" : ""}`);
const best = hits[0];
const title = hits.length === 1
  ? `🪁 ${best.spot.name} ${dayName(best.d).toLowerCase()} : ${LEVELS[best.sum.level].label}`
  : `🪁 ${hits.length} créneaux kite ${evening ? "à venir" : "aujourd'hui"}`;
const body = lines.join("\n");
console.log(title + "\n" + body);
if (dryRun) process.exit(0);

// Paramètres passés dans l'URL (évite les problèmes d'accents dans les en-têtes HTTP).
const params = new URLSearchParams({
  title,
  tags: "kite",
  priority: LEVELS[best.sum.level].rank >= 3 ? "high" : "default",
  click: `${APP_URL}#/spot/${encodeURIComponent(best.spot.id)}/${best.d}`,
});
if (config.email) params.set("email", config.email);
const res = await fetch(`https://ntfy.sh/${encodeURIComponent(config.topic)}?${params}`, { method: "POST", body });
if (!res.ok) {
  console.error("Envoi ntfy impossible :", res.status, await res.text());
  process.exit(1);
}
console.log("Notification envoyée.");
