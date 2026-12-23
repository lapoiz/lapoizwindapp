// Administration : connexion, formulaire d'édition des spots et export Excel.
import { gh } from "./github.js";

const DIR_KEYS = ["n", "nne", "ne", "ene", "e", "ese", "se", "sse", "s", "ssw", "sw", "wsw", "w", "wnw", "nw", "nnw"];
const DIR_LABELS = ["N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE", "S", "SSO", "SO", "OSO", "O", "ONO", "NO", "NNO"];
const DIR_COLORS = { "-1": "#ef4d4d", 0: "#ffb020", 1: "#7ed957", 2: "#19c37d" };
const DIR_NAMES = { "-1": "Impossible", 0: "Déconseillé", 1: "OK", 2: "Top" };
const Z0_BY_REGION = { pdc: 4.8, som: 5.1, sem: 4.8, cal: 4.7, paca: 0 };

const LINKS = [
  ["windfinder", "Windfinder"], ["windguru", "Windguru"], ["meteofrance", "Météo-France"],
  ["meteoconsult", "MeteoConsult"], ["allosurf", "AlloSurf"], ["merteo", "Merteo"],
  ["waterTemp", "Température de l'eau"], ["webcam", "Webcam"], ["beacon", "Balise"], ["tide", "Marées (maree.info)"],
];
const TEXTS = [
  ["shortDesc", "Description courte"], ["desc", "Description"], ["orientationDesc", "Orientation du vent"],
  ["tideDesc", "Marée"], ["waveDesc", "Vagues"], ["foilDesc", "Foil"], ["summerDesc", "Contraintes en été"], ["access", "Accès"],
];
const TIDES = [["top", "Top"], ["ok", "OK"], ["warn", "Attention (warn)"], ["ko", "KO"]];

let ctx;
export function initAdmin(context) {
  ctx = context;
}

const esc = (s) => ctx.esc(s);

// ---------- Connexion ----------

export function renderAdmin() {
  const { view } = ctx;
  if (gh.loggedIn) {
    view.innerHTML = `
      <div class="card">
        <h3>Administration</h3>
        <p>Connecté en tant que <b>${esc(gh.user)}</b>.</p>
        <div class="actions">
          <a class="btn" href="#/new">➕ Ajouter un spot</a>
          <button class="btn secondary" id="exportBtn">📥 Exporter en Excel</button>
        </div>
        <p class="note">Pour modifier ou supprimer un spot, ouvre sa fiche et touche « ✏️ Modifier ».
          Les changements sont visibles par tous d'ici 1 à 2 minutes.</p>
        <button class="btn secondary" id="logoutBtn">Se déconnecter</button>
      </div>
      <div class="card settings" id="alertsCard"><h3>🔔 Alertes</h3><p class="note">Chargement…</p></div>`;
    ctx.$("#logoutBtn").addEventListener("click", () => { gh.logout(); ctx.reload(); });
    ctx.$("#exportBtn").addEventListener("click", exportExcel);
    renderAlerts();
    return;
  }
  const { owner, repo } = window.APP_CONFIG.github;
  view.innerHTML = `
    <form class="card settings" id="loginForm">
      <h3>🔐 Connexion administrateur</h3>
      <label for="token">Clé GitHub (token)</label>
      <input id="token" type="password" autocomplete="current-password" placeholder="github_pat_…" required>
      <p class="error" id="loginError" hidden></p>
      <button class="btn" type="submit">Se connecter</button>
      <p class="note">La clé reste enregistrée sur cet appareil uniquement, jusqu'à la déconnexion.</p>
    </form>
    <div class="card">
      <h3>Créer la clé (une seule fois)</h3>
      <ol class="note">
        <li>Ouvre <a href="https://github.com/settings/personal-access-tokens/new" target="_blank" rel="noopener">GitHub › Fine-grained token</a>.</li>
        <li>Nom : <i>LaPoizWindApp</i>. Expiration : la durée de ton choix.</li>
        <li>Repository access : « Only select repositories » › <b>${esc(owner)}/${esc(repo)}</b>.</li>
        <li>Permissions › Repository permissions › <b>Contents : Read and write</b>.</li>
        <li>« Generate token », copie la clé et colle-la ci-dessus.</li>
      </ol>
    </div>`;
  ctx.$("#loginForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const btn = e.target.querySelector("button");
    const err = ctx.$("#loginError");
    btn.disabled = true;
    btn.textContent = "Vérification…";
    try {
      await gh.login(ctx.$("#token").value);
      await ctx.reload();
    } catch (ex) {
      err.hidden = false;
      err.textContent = ex.message;
      btn.disabled = false;
      btn.textContent = "Se connecter";
    }
  });
}

// ---------- Alertes (alerts/config.json, lu par la tâche planifiée GitHub) ----------

const ALERTS_PATH = "alerts/config.json";
const randomTopic = () => "lapoizwind-" + Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => (b % 36).toString(36)).join("");

async function renderAlerts() {
  const card = ctx.$("#alertsCard");
  let file;
  try {
    file = await gh.readJson(ALERTS_PATH);
  } catch (ex) {
    if (card.isConnected) card.innerHTML = `<h3>🔔 Alertes</h3><p class="error">${esc(ex.message)}</p>`;
    return;
  }
  // L'écran a pu être redessiné pendant le chargement.
  if (!card.isConnected) return;
  const { state } = ctx;
  const cfg = {
    enabled: false, topic: "", email: "", spots: [], minLevel: "ok", minHours: 2, daysAhead: 3,
    ...(file?.data || {}),
  };
  if (!cfg.topic) cfg.topic = randomTopic();
  if (!cfg.spots.length) cfg.spots = [...state.favorites];
  const { owner, repo } = window.APP_CONFIG.github;
  const spots = [...state.spots].sort((a, b) => a.name.localeCompare(b.name, "fr"));

  card.innerHTML = `
    <h3>🔔 Alertes</h3>
    <p class="note">Deux fois par jour (vers 7h pour la journée, vers 18h pour les jours suivants), une tâche automatique vérifie les prévisions
      de tes spots suivis et t'envoie une notification s'ils deviennent navigables.</p>
    <label class="check"><input type="checkbox" id="alEnabled" ${cfg.enabled ? "checked" : ""}> Activer les alertes</label>

    <label for="alTopic">Sujet ntfy (ton canal privé de notifications)</label>
    <div class="row"><input id="alTopic" value="${esc(cfg.topic)}"><button type="button" class="btn secondary small" id="alCopy" style="flex:0 0 auto">📋</button></div>
    <ol class="note">
      <li>Installe l'app gratuite <a href="https://play.google.com/store/apps/details?id=io.heckel.ntfy" target="_blank" rel="noopener">ntfy</a> sur ton téléphone.</li>
      <li>Dans ntfy, touche « + » et abonne-toi au sujet ci-dessus (serveur ntfy.sh).</li>
      <li>Touche « Envoyer un test » ci-dessous pour vérifier.</li>
    </ol>
    <label for="alEmail">Recevoir aussi par e-mail (facultatif)</label>
    <input id="alEmail" type="email" value="${esc(cfg.email || "")}" placeholder="toi@exemple.fr">

    <label>Spots suivis</label>
    <div class="spot-checks">${spots.map((s) => `<label class="check"><input type="checkbox" name="alSpot" value="${esc(s.id)}" ${cfg.spots.includes(s.id) ? "checked" : ""}> ${esc(s.name)}</label>`).join("")}</div>

    <div class="row">
      <div><label for="alLevel">Niveau minimum</label><select id="alLevel">
        <option value="ok" ${cfg.minLevel === "ok" ? "selected" : ""}>Bon</option>
        <option value="top" ${cfg.minLevel === "top" ? "selected" : ""}>Top</option></select></div>
      <div><label for="alHours">Heures mini</label><input id="alHours" type="number" min="1" max="12" value="${cfg.minHours}"></div>
      <div><label for="alDays">Jours à l'avance</label><input id="alDays" type="number" min="1" max="6" value="${cfg.daysAhead}"></div>
    </div>
    <p class="note">La plage de vent (${state.settings.windMin}–${state.settings.windMax} nds), ton poids et tes ailes sont repris de tes réglages au moment de l'enregistrement.</p>
    <p class="error" id="alError" hidden></p>
    <div class="actions">
      <button type="button" class="btn" id="alSave">💾 Enregistrer les alertes</button>
      <button type="button" class="btn secondary" id="alTest">🔔 Envoyer un test</button>
    </div>
    <p class="note">Pour lancer une vérification tout de suite : <a href="https://github.com/${owner}/${repo}/actions/workflows/alerts.yml" target="_blank" rel="noopener">GitHub › Actions › Alertes kite</a> › « Run workflow ».</p>`;

  const err = (m) => { const e = ctx.$("#alError"); e.hidden = !m; e.textContent = m || ""; };
  ctx.$("#alCopy").addEventListener("click", () => navigator.clipboard?.writeText(ctx.$("#alTopic").value.trim()).then(() => ctx.showBanner("Sujet copié.")));
  ctx.$("#alTest").addEventListener("click", async () => {
    const topic = ctx.$("#alTopic").value.trim();
    if (!topic) return err("Indique un sujet ntfy.");
    try {
      const r = await fetch(`https://ntfy.sh/${encodeURIComponent(topic)}?title=${encodeURIComponent("🪁 Test LaPoizWindApp")}&tags=kite`, {
        method: "POST", body: "Les alertes kite arriveront ici.",
      });
      if (!r.ok) throw new Error(r.status);
      ctx.showBanner("🔔 Notification de test envoyée.");
      setTimeout(() => ctx.showBanner(""), 4000);
    } catch { err("Envoi impossible (connexion ?)."); }
  });
  ctx.$("#alSave").addEventListener("click", async (e) => {
    err("");
    const topic = ctx.$("#alTopic").value.trim();
    if (!/^[A-Za-z0-9_-]{6,64}$/.test(topic)) return err("Le sujet doit faire 6 à 64 caractères (lettres, chiffres, - ou _).");
    const data = {
      enabled: ctx.$("#alEnabled").checked,
      topic,
      email: ctx.$("#alEmail").value.trim(),
      spots: [...card.querySelectorAll("[name=alSpot]:checked")].map((c) => c.value),
      minLevel: ctx.$("#alLevel").value,
      minHours: Number(ctx.$("#alHours").value) || 2,
      daysAhead: Number(ctx.$("#alDays").value) || 3,
      settings: {
        windMin: state.settings.windMin, windMax: state.settings.windMax,
        weight: state.settings.weight, sails: state.settings.sails, kites: state.settings.kites || [],
      },
    };
    if (data.enabled && !data.spots.length) return err("Choisis au moins un spot.");
    const btn = e.target;
    btn.disabled = true;
    btn.textContent = "Enregistrement…";
    try {
      const current = await gh.readJson(ALERTS_PATH);
      await gh.writeJson(ALERTS_PATH, data, current?.sha, "Réglage des alertes");
      ctx.showBanner("✅ Alertes enregistrées.");
      setTimeout(() => ctx.showBanner(""), 4000);
    } catch (ex) {
      err(ex.message);
    } finally {
      btn.disabled = false;
      btn.textContent = "💾 Enregistrer les alertes";
    }
  });
}

// ---------- Formulaire ----------

function decodeEntities(html) {
  if (!html) return "";
  return String(html).replace(/&(?!lt;|gt;|amp;|quot;)(#?\w+);/g, (m) => {
    const t = document.createElement("textarea");
    t.innerHTML = m;
    return t.value;
  });
}

function textToHtml(v) {
  v = v.trim();
  if (!v) return null;
  if (/<\/?(p|br|strong|em|b|i|u|ul|ol|li|a|span)\b[^>]*>/i.test(v)) return v;
  return v.split(/\n+/).map((p) => `<p>${esc(p)}</p>`).join("");
}

const rangesToText = (r) => (r || []).map(([a, b]) => `${a}-${b}`).join(" ; ");
function textToRanges(v) {
  const out = [];
  for (const part of v.split(/[;\n]/)) {
    const m = part.replace(",", ".").match(/(-?\d+(?:\.\d+)?)\s*(?:->|-|à|–)\s*(-?\d+(?:\.\d+)?)/);
    if (m) out.push([Number(m[1]), Number(m[2])]);
    else if (part.trim()) throw new Error(`Plage de marée invalide : « ${part.trim()} » (format attendu : 0-8)`);
  }
  return out;
}

function slug(name) {
  return name.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "").slice(0, 10) || "spot";
}

function emptySpot() {
  return {
    id: "", name: "", region: "", regionCode: "", rating: null, lat: null, lng: null, z0: 0,
    dirs: Array(16).fill(0), tide: { top: [], ok: [], warn: [], ko: [] },
    foil: false, summerConstraint: false, links: {}, extraLinks: [],
  };
}

function roseSvg(dirs) {
  const cx = 110, cy = 110, r = 100, r0 = 26;
  const pt = (a, rad) => { const t = (a - 90) * Math.PI / 180; return [cx + rad * Math.cos(t), cy + rad * Math.sin(t)]; };
  let svg = `<svg viewBox="0 0 220 220" class="rose-edit">`;
  dirs.forEach((v, i) => {
    const [x1, y1] = pt(i * 22.5 - 11.25, r), [x2, y2] = pt(i * 22.5 + 11.25, r);
    const [x3, y3] = pt(i * 22.5 + 11.25, r0), [x4, y4] = pt(i * 22.5 - 11.25, r0);
    const [lx, ly] = pt(i * 22.5, (r + r0) / 2 + 8);
    svg += `<g data-dir="${i}" style="cursor:pointer">
      <path d="M${x1},${y1} A${r},${r} 0 0 1 ${x2},${y2} L${x3},${y3} A${r0},${r0} 0 0 0 ${x4},${y4} Z" fill="${DIR_COLORS[v]}" stroke="#0b1d2e" stroke-width="2"/>
      <text x="${lx}" y="${ly + 3}" text-anchor="middle" font-size="9" font-weight="700" fill="#08131d" pointer-events="none">${DIR_LABELS[i]}</text></g>`;
  });
  return svg + `</svg>`;
}

function field(name, label, value, type = "text", extra = "") {
  return `<label for="f-${name}">${label}</label><input id="f-${name}" name="${name}" type="${type}" value="${esc(value ?? "")}" ${extra}>`;
}

function extraLinkRow(l = {}) {
  return `<div class="extra-row">
    <input name="xurl" type="url" placeholder="URL" value="${esc(l.url || "")}">
    <input name="xtitle" placeholder="Titre" value="${esc(l.title || "")}">
    <input name="xcomment" placeholder="Commentaire" value="${esc(l.comment || "")}">
    <button type="button" class="btn secondary small" data-remove-link>🗑️ Retirer ce lien</button>
  </div>`;
}

export function renderEditor(id) {
  const { view, state } = ctx;
  if (!gh.loggedIn) { location.hash = "#/admin"; return; }
  const isNew = !id;
  const original = isNew ? null : state.spots.find((s) => s.id === id);
  if (!isNew && !original) { view.innerHTML = `<div class="empty">Spot introuvable.</div>`; return; }
  const spot = structuredClone(original || emptySpot());
  ctx.setTitle(isNew ? "Nouveau spot" : `Modifier : ${spot.name}`);

  const regions = [...new Map(state.spots.map((s) => [s.regionCode, s.region])).entries()];
  view.innerHTML = `
    <form id="spotForm" class="settings" novalidate>
      <datalist id="regionList">${regions.map(([, n]) => `<option value="${esc(n)}">`).join("")}</datalist>
      <datalist id="regionCodeList">${regions.map(([c]) => `<option value="${esc(c)}">`).join("")}</datalist>

      <div class="card"><h3>Identité</h3>
        ${field("name", "Nom *", spot.name, "text", "required")}
        ${field("id", "Code du spot (identifiant unique)", spot.id, "text", isNew ? `placeholder="Généré depuis le nom si vide"` : "readonly")}
        <div class="row">
          <div>${field("region", "Région", spot.region, "text", `list="regionList"`)}</div>
          <div>${field("regionCode", "Code région", spot.regionCode, "text", `list="regionCodeList"`)}</div>
        </div>
        ${field("rating", "Note (0 à 5)", spot.rating, "number", `min="0" max="5" step="0.5"`)}
      </div>

      <div class="card"><h3>Position</h3>
        <div id="editMap" class="edit-map"></div>
        <p class="note">Touche la carte ou déplace le repère pour placer le spot.</p>
        <button type="button" class="btn secondary" id="myPos">📍 Utiliser ma position</button>
        <div class="row">
          <div>${field("lat", "Latitude", spot.lat, "number", `step="any"`)}</div>
          <div>${field("lng", "Longitude", spot.lng, "number", `step="any"`)}</div>
        </div>
        ${field("z0", "Correction marée z0 (m)", spot.z0, "number", `step="0.01"`)}
        <p class="note">Hauteur du niveau moyen au-dessus du zéro des cartes : environ 4,5 à 5,7 m en Manche, 0 en Méditerranée.</p>
        <div class="row">
          <div>${field("tideShift", "Décalage marée (min)", spot.tideShift, "number", `step="1"`)}</div>
          <div>${field("tideScale", "Échelle marée", spot.tideScale, "number", `step="0.001"`)}</div>
          <div>${field("tideUnit", "Unité de hauteur (m)", spot.tideUnit, "number", `step="0.01"`)}</div>
        </div>
        <p class="note">Ces valeurs sont calculées par l'outil de calage (tools/calibrate_tides.py). Laisse-les vides pour un nouveau spot.</p>
      </div>

      <div class="card"><h3>Orientations du vent</h3>
        <div id="roseBox">${roseSvg(spot.dirs)}</div>
        <p class="note">Touche un secteur pour changer : Impossible → Déconseillé → OK → Top.</p>
        <div class="legend">${Object.entries(DIR_NAMES).map(([k, n]) => `<span><i style="background:${DIR_COLORS[k]}"></i>${n}</span>`).join("")}</div>
      </div>

      <div class="card"><h3>Marée (hauteur d'eau en m)</h3>
        ${TIDES.map(([k, l]) => field(`tide.${k}`, l, rangesToText(spot.tide?.[k]), "text", `placeholder="ex. 0-8 ; 9-10" inputmode="decimal"`)).join("")}
        <p class="note">Laisse vide pour ignorer. Plusieurs plages possibles, séparées par « ; ».</p>
      </div>

      <div class="card"><h3>Trajet depuis Paris</h3>
        <div class="row">
          <div>${field("distKm", "Distance (km)", spot.distKm, "number")}</div>
          <div>${field("distKmHighway", "Dont autoroute (km)", spot.distKmHighway, "number")}</div>
        </div>
        <div class="row">
          <div>${field("timeMin", "Durée (minutes)", spot.timeMin, "number")}</div>
          <div>${field("toll", "Péage (€)", spot.toll, "number", `step="0.1"`)}</div>
        </div>
      </div>

      <div class="card"><h3>Caractéristiques</h3>
        <label class="check"><input type="checkbox" name="foil" ${spot.foil ? "checked" : ""}> Spot adapté au foil</label>
        <label class="check"><input type="checkbox" name="summerConstraint" ${spot.summerConstraint ? "checked" : ""}> Contraintes en été</label>
      </div>

      <div class="card"><h3>Descriptions</h3>
        ${TEXTS.map(([k, l]) => `<label for="f-${k}">${l}</label><textarea id="f-${k}" name="${k}" rows="${k === "shortDesc" ? 2 : 4}">${esc(decodeEntities(spot[k]))}</textarea>`).join("")}
        <p class="note">Texte simple (un paragraphe par ligne) ou HTML (&lt;p&gt;, &lt;strong&gt;, &lt;br&gt;).</p>
      </div>

      <div class="card"><h3>Liens météo</h3>
        ${LINKS.map(([k, l]) => field(`links.${k}`, l, spot.links?.[k], "url", `placeholder="https://…"`)).join("")}
      </div>

      <div class="card"><h3>Autres liens</h3>
        <div id="extraLinks">${(spot.extraLinks || []).map(extraLinkRow).join("")}</div>
        <button type="button" class="btn secondary" id="addLink">➕ Ajouter un lien</button>
      </div>

      <p class="error" id="formError" hidden></p>
      <div class="actions sticky-actions">
        <button type="submit" class="btn" id="saveBtn">💾 Enregistrer</button>
        <a class="btn secondary" href="${isNew ? "#/admin" : `#/spot/${encodeURIComponent(spot.id)}`}">Annuler</a>
      </div>
      ${isNew ? "" : `<button type="button" class="btn danger" id="deleteBtn">🗑️ Supprimer ce spot</button>`}
    </form>`;

  const form = ctx.$("#spotForm");

  // Rose des vents cliquable
  ctx.$("#roseBox").addEventListener("click", (e) => {
    const g = e.target.closest("[data-dir]");
    if (!g) return;
    const i = Number(g.dataset.dir);
    spot.dirs[i] = spot.dirs[i] >= 2 ? -1 : spot.dirs[i] + 1;
    ctx.$("#roseBox").innerHTML = roseSvg(spot.dirs);
  });

  // Carte de positionnement
  const latIn = form.elements.lat, lngIn = form.elements.lng;
  const start = spot.lat != null && spot.lng != null ? [spot.lat, spot.lng] : null;
  const map = L.map("editMap").setView(start || [49.8, 1.2], start ? 13 : 6);
  ctx.state.map = map;
  L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom: 18, attribution: "© OpenStreetMap" }).addTo(map);
  let marker = null;
  const place = (lat, lng, pan) => {
    lat = Math.round(lat * 1e6) / 1e6; lng = Math.round(lng * 1e6) / 1e6;
    latIn.value = lat; lngIn.value = lng;
    if (!marker) {
      marker = L.marker([lat, lng], { draggable: true }).addTo(map);
      marker.on("dragend", () => { const p = marker.getLatLng(); place(p.lat, p.lng); });
    } else marker.setLatLng([lat, lng]);
    if (pan) map.setView([lat, lng], Math.max(map.getZoom(), 13));
  };
  if (start) place(start[0], start[1]);
  map.on("click", (e) => place(e.latlng.lat, e.latlng.lng));
  const fromInputs = () => {
    const lat = parseFloat(latIn.value), lng = parseFloat(lngIn.value);
    if (Number.isFinite(lat) && Number.isFinite(lng)) place(lat, lng, true);
  };
  latIn.addEventListener("change", fromInputs);
  lngIn.addEventListener("change", fromInputs);
  ctx.$("#myPos").addEventListener("click", () => {
    navigator.geolocation?.getCurrentPosition(
      (p) => place(p.coords.latitude, p.coords.longitude, true),
      () => ctx.showBanner("Position GPS indisponible (autorise la localisation)."),
      { enableHighAccuracy: true, timeout: 15000 });
  });

  // Région → correction de marée par défaut pour un nouveau spot
  form.elements.regionCode.addEventListener("change", (e) => {
    const z = Z0_BY_REGION[e.target.value.trim()];
    if (isNew && z !== undefined && !Number(form.elements.z0.value)) form.elements.z0.value = z;
  });
  form.elements.region.addEventListener("change", (e) => {
    const match = regions.find(([, n]) => n === e.target.value);
    if (match && !form.elements.regionCode.value) {
      form.elements.regionCode.value = match[0];
      form.elements.regionCode.dispatchEvent(new Event("change"));
    }
  });

  // Liens supplémentaires
  ctx.$("#addLink").addEventListener("click", () => ctx.$("#extraLinks").insertAdjacentHTML("beforeend", extraLinkRow()));
  ctx.$("#extraLinks").addEventListener("click", (e) => {
    if (e.target.closest("[data-remove-link]")) e.target.closest(".extra-row").remove();
  });

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const errBox = ctx.$("#formError");
    errBox.hidden = true;
    let updated;
    try {
      updated = readForm(form, spot, isNew);
    } catch (ex) {
      errBox.hidden = false;
      errBox.textContent = ex.message;
      errBox.scrollIntoView({ behavior: "smooth", block: "center" });
      return;
    }
    await save(ctx.$("#saveBtn"), isNew ? `Ajout du spot ${updated.name}` : `Modification du spot ${updated.name}`, (data) => {
      if (isNew) {
        if (data.spots.some((s) => s.id === updated.id)) throw new Error(`Le code « ${updated.id} » existe déjà.`);
        data.spots.push(updated);
      } else {
        const i = data.spots.findIndex((s) => s.id === updated.id);
        if (i < 0) throw new Error("Ce spot a été supprimé entre-temps.");
        data.spots[i] = updated;
      }
    }, `#/spot/${encodeURIComponent(updated.id)}`);
  });

  ctx.$("#deleteBtn")?.addEventListener("click", async (e) => {
    if (!confirm(`Supprimer définitivement « ${spot.name} » ?`)) return;
    await save(e.target, `Suppression du spot ${spot.name}`, (data) => {
      data.spots = data.spots.filter((s) => s.id !== spot.id);
    }, "#/");
  });
}

function readForm(form, spot, isNew) {
  const v = (n) => form.elements[n].value.trim();
  const num = (n) => { const x = v(n).replace(",", "."); return x === "" ? null : Number(x); };
  const name = v("name");
  if (!name) throw new Error("Le nom est obligatoire.");
  let id = isNew ? (v("id") || slug(name)) : spot.id;
  if (isNew) {
    id = slug(id);
    const base = id;
    for (let n = 2; ctx.state.spots.some((s) => s.id === id); n++) id = `${base}${n}`;
  }
  const lat = num("lat"), lng = num("lng");
  if ((lat == null) !== (lng == null)) throw new Error("Renseigne la latitude et la longitude, ou aucune des deux.");
  if (lat != null && (Math.abs(lat) > 90 || Math.abs(lng) > 180)) throw new Error("Coordonnées GPS invalides.");
  const rating = num("rating");
  if (rating != null && (rating < 0 || rating > 5)) throw new Error("La note doit être entre 0 et 5.");

  const tide = {};
  for (const [k] of TIDES) tide[k] = textToRanges(v(`tide.${k}`));
  const links = {};
  for (const [k] of LINKS) if (v(`links.${k}`)) links[k] = v(`links.${k}`);
  const extraLinks = [...form.querySelectorAll(".extra-row")].map((row) => ({
    url: row.querySelector("[name=xurl]").value.trim(),
    title: row.querySelector("[name=xtitle]").value.trim(),
    comment: row.querySelector("[name=xcomment]").value.trim() || null,
  })).filter((l) => l.url).map((l) => ({ ...l, title: l.title || l.url }));

  const out = {
    ...spot, id, name, region: v("region") || null, regionCode: v("regionCode") || null, rating,
    lat, lng, z0: num("z0") ?? 0, tideShift: num("tideShift"), tideScale: num("tideScale"), tideUnit: num("tideUnit"),
    distKm: num("distKm"), distKmHighway: num("distKmHighway"), timeMin: num("timeMin"), toll: num("toll"),
    foil: form.elements.foil.checked, summerConstraint: form.elements.summerConstraint.checked,
    tide, links, extraLinks, dirs: [...spot.dirs],
  };
  for (const [k] of TEXTS) out[k] = textToHtml(form.elements[k].value);
  return out;
}

async function save(btn, message, mutate, nextHash) {
  const label = btn.textContent;
  btn.disabled = true;
  btn.textContent = "Enregistrement…";
  try {
    const data = await gh.update(mutate, message);
    await ctx.afterSave(data);
    ctx.showBanner("✅ Enregistré. Visible par tous d'ici 1 à 2 minutes.");
    setTimeout(() => ctx.showBanner(""), 6000);
    location.hash = nextHash;
  } catch (ex) {
    btn.disabled = false;
    btn.textContent = label;
    const err = ctx.$("#formError");
    if (err) { err.hidden = false; err.textContent = ex.message; err.scrollIntoView({ behavior: "smooth", block: "center" }); }
    else alert(ex.message);
  }
}

// ---------- Export Excel ----------

function loadScript(src) {
  return new Promise((resolve, reject) => {
    if (window.XLSX) return resolve();
    const s = document.createElement("script");
    s.src = src;
    s.onload = resolve;
    s.onerror = () => reject(new Error("Impossible de charger le module Excel (connexion requise)."));
    document.head.appendChild(s);
  });
}

const fmtRanges = (r) => (r?.length ? r.map(([a, b]) => `${a.toFixed(1)}->${b.toFixed(1)}`).join(";") : null);

export async function exportExcel() {
  try {
    await loadScript("vendor/xlsx/xlsx.mini.min.js");
  } catch (ex) {
    alert(ex.message);
    return;
  }
  const header = ["Nom", "ShortDescription", "Description", "MareeDesc", "OrientationDesc", "FoilDesc", "WaveDesc",
    "ContraintEteDesc", "Localisation", "CodeSpot", "Region", "CodeRegion", "Note", "DistFromParis",
    "DistFromParisAutoroute", "TimeFromParis", "PéageFromParis", "IsFoil", "IsContraintEte", "Long", "Lat",
    "Windfinder", "Windguru", "Meteo France", "MeteoConsult", "AlloSurf", "Merteo", "Temp eau", "Webcam", "Balise",
    "Maree", "top", "OK", "warn", "KO", ...DIR_KEYS];
  for (let i = 1; i <= 4; i++) header.push(`URL${i}`, `Titre${i}`, `Commentaire${i}`);
  header.push("Z0", "TideShift", "TideScale", "TideUnit");

  const rows = ctx.state.spots.map((s) => {
    const l = s.links || {};
    const row = [s.name, s.shortDesc, s.desc, s.tideDesc, s.orientationDesc, s.foilDesc, s.waveDesc, s.summerDesc,
      s.access, s.id, s.region, s.regionCode, s.rating, s.distKm, s.distKmHighway, s.timeMin, s.toll,
      s.foil, s.summerConstraint, s.lng, s.lat, l.windfinder, l.windguru, l.meteofrance, l.meteoconsult,
      l.allosurf, l.merteo, l.waterTemp, l.webcam, l.beacon, l.tide,
      fmtRanges(s.tide?.top), fmtRanges(s.tide?.ok), fmtRanges(s.tide?.warn), fmtRanges(s.tide?.ko), ...s.dirs];
    for (let i = 0; i < 4; i++) {
      const x = s.extraLinks?.[i];
      row.push(x?.url ?? null, x?.title ?? null, x?.comment ?? null);
    }
    row.push(s.z0, s.tideShift, s.tideScale, s.tideUnit);
    return row.map((c) => c ?? null);
  });

  const ws = XLSX.utils.aoa_to_sheet([header, ...rows]);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, "Spots from LaPoiz");
  const d = new Date();
  XLSX.writeFile(wb, `spots-LaPoizWindApp-${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}.xlsx`);
}
