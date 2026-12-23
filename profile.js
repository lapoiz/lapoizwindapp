// Espace profil : point de départ, poids et quiver d'ailes avec leurs plages de vent.

const COLORS = ["#2fa3ff", "#19c37d", "#ffb020", "#c38bff", "#ff7ac6", "#4dd8e6", "#7ed957", "#ef4d4d"];

let ctx;
export function initProfile(context) {
  ctx = context;
}

const esc = (s) => ctx.esc(s);
const kitesOf = (settings) => [...(settings.kites || [])].sort((a, b) => a.windMin - b.windMin || b.size - a.size);
const kiteName = (k) => [k.brand, k.model, k.year].filter(Boolean).join(" ");
const fmt = (n) => String(n).replace(".", ",");

// Couverture du quiver : segments couverts et trous entre la plus petite et la plus grande valeur.
export function coverage(kites) {
  const ranges = kites.map((k) => [k.windMin, k.windMax]).sort((a, b) => a[0] - b[0]);
  const covered = [], gaps = [];
  for (const [a, b] of ranges) {
    const last = covered[covered.length - 1];
    if (last && a <= last[1]) last[1] = Math.max(last[1], b);
    else {
      if (last) gaps.push([last[1], a]);
      covered.push([a, b]);
    }
  }
  return { covered, gaps };
}

export function kiteChart(kites, settings) {
  if (!kites.length) return "";
  const rowH = 30, padL = 96, padR = 10, top = 8, W = 340;
  const xmax = Math.max(30, Math.ceil((Math.max(...kites.map((k) => k.windMax)) + 2) / 5) * 5);
  const rowsH = kites.length * rowH;
  const covY = top + rowsH + 8, axisY = covY + 22, H = axisY + 14;
  const x = (v) => padL + (Math.min(v, xmax) / xmax) * (W - padL - padR);

  let svg = `<svg viewBox="0 0 ${W} ${H}" class="chart" role="img" aria-label="Plages de vent de mes ailes">`;
  const { windMin, windMax } = settings;
  if (windMin < xmax) {
    svg += `<rect x="${x(windMin)}" y="${top}" width="${x(windMax) - x(windMin)}" height="${axisY - top - 4}" fill="#ffd23f" opacity=".07"/>`;
  }
  for (let v = 0; v <= xmax; v += 5) {
    svg += `<line x1="${x(v)}" x2="${x(v)}" y1="${top}" y2="${axisY - 4}" stroke="#2b4d6c" stroke-width=".6"/>
      <text x="${x(v)}" y="${axisY + 6}" text-anchor="middle" font-size="8" fill="#9db6cc">${v}</text>`;
  }
  for (const v of [windMin, windMax].filter((v) => v <= xmax)) {
    svg += `<line x1="${x(v)}" x2="${x(v)}" y1="${top}" y2="${axisY - 4}" stroke="#ffd23f" stroke-width=".8" stroke-dasharray="3 3"/>`;
  }
  kites.forEach((k, i) => {
    const y = top + i * rowH, c = COLORS[i % COLORS.length];
    const w = Math.max(2, x(k.windMax) - x(k.windMin));
    svg += `<text x="${padL - 6}" y="${y + 13}" text-anchor="end" font-size="11" font-weight="700" fill="#eaf3fb">${fmt(k.size)} m²</text>
      <text x="${padL - 6}" y="${y + 23}" text-anchor="end" font-size="7.5" fill="#9db6cc">${esc(kiteName(k).slice(0, 22))}</text>
      <rect x="${x(k.windMin)}" y="${y + 5}" width="${w}" height="${rowH - 10}" rx="6" fill="${c}" opacity=".85">
        <title>${esc(kiteName(k) || "Aile")} ${fmt(k.size)} m² : ${k.windMin}–${k.windMax} nds</title></rect>
      <text x="${x(k.windMin) + w / 2}" y="${y + rowH / 2 + 3}" text-anchor="middle" font-size="9" font-weight="700" fill="#08131d">${k.windMin}–${k.windMax}</text>`;
  });
  const { covered, gaps } = coverage(kites);
  svg += `<text x="${padL - 6}" y="${covY + 10}" text-anchor="end" font-size="9" fill="#9db6cc">Couverture</text>`;
  for (const [a, b] of covered) svg += `<rect x="${x(a)}" y="${covY + 3}" width="${x(b) - x(a)}" height="9" rx="3" fill="#19c37d"/>`;
  for (const [a, b] of gaps) svg += `<rect x="${x(a)}" y="${covY + 3}" width="${x(b) - x(a)}" height="9" rx="3" fill="#ef4d4d"><title>Trou ${a}–${b} nds</title></rect>`;
  return svg + "</svg>";
}

export function renderProfile() {
  const { state, view, $ } = ctx;
  const s = state.settings;
  const kites = kitesOf(s);
  const { covered, gaps } = coverage(kites);
  const summary = kites.length
    ? `Ton quiver couvre de <b>${covered[0][0]}</b> à <b>${covered[covered.length - 1][1]} nds</b>${gaps.length
      ? `, avec ${gaps.length > 1 ? "des trous" : "un trou"} : ${gaps.map(([a, b]) => `<span class="cell ko">${a}–${b} nds</span>`).join(" ")}`
      : " sans trou"}.`
    : "";

  view.innerHTML = `
    <div class="card settings">
      <h3>👤 Mon profil</h3>
      <label for="homeQ">Point de départ (pour les distances et temps de trajet)</label>
      <div class="row">
        <input id="homeQ" type="search" placeholder="Ville ou adresse" value="${esc(s.home?.name || "")}">
        <button class="btn secondary small" id="homeSearch" style="flex:0 0 auto">🔍</button>
      </div>
      <button class="btn secondary" id="homeGps" style="margin-top:8px">📍 Utiliser ma position actuelle</button>
      <p class="note" id="homeNote">Actuellement : <b>${esc(ctx.homeName())}</b>${ctx.isParisDefault() ? " (temps de trajet et péages de l'Excel)" : " (temps de trajet calculés par OSRM)"}.</p>
      <label for="weight">Mon poids (kg)</label>
      <input id="weight" type="number" min="30" max="150" value="${s.weight ?? ""}">
    </div>

    <div class="card settings">
      <h3>🪁 Mes ailes</h3>
      ${kites.length ? `<div class="kites">${kites.map((k, i) => `
        <div class="kite">
          <span class="kite-size" style="border-color:${COLORS[i % COLORS.length]}">${fmt(k.size)}<small>m²</small></span>
          <div class="kite-info"><b>${esc(kiteName(k) || "Aile sans nom")}</b><small>💨 ${k.windMin}–${k.windMax} nds</small></div>
          <button class="icon-btn small" data-edit="${esc(k.id)}" aria-label="Modifier">✏️</button>
          <button class="icon-btn small" data-del="${esc(k.id)}" aria-label="Supprimer">🗑️</button>
        </div>`).join("")}</div>`
        : `<p class="note">Aucune aile enregistrée. Ajoute ton matériel pour que l'aile conseillée corresponde à tes vraies plages de vent.</p>`}
      <form id="kiteForm" class="kite-form" hidden>
        <input type="hidden" id="kId">
        <div class="row">
          <div><label for="kBrand">Marque</label><input id="kBrand" type="text" placeholder="North, Duotone…" autocomplete="off"></div>
          <div><label for="kModel">Modèle</label><input id="kModel" type="text" placeholder="Rebel, Evo…" autocomplete="off"></div>
        </div>
        <div class="row">
          <div><label for="kYear">Année</label><input id="kYear" type="number" min="1990" max="${new Date().getFullYear() + 1}" placeholder="${new Date().getFullYear()}"></div>
          <div><label for="kSize">Taille (m²)</label><input id="kSize" type="number" min="1" max="25" step="0.5" required></div>
        </div>
        <div class="row">
          <div><label for="kMin">Vent min (nds)</label><input id="kMin" type="number" min="0" max="70" required></div>
          <div><label for="kMax">Vent max (nds)</label><input id="kMax" type="number" min="1" max="80" required></div>
        </div>
        <p class="error" id="kErr" hidden></p>
        <div class="actions" style="margin:10px 0 0">
          <button type="submit" class="btn" id="kSave">Enregistrer</button>
          <button type="button" class="btn secondary" id="kCancel">Annuler</button>
        </div>
      </form>
      <button class="btn secondary" id="kAdd" style="margin-top:8px;width:100%">＋ Ajouter une aile</button>
    </div>

    ${kites.length ? `<div class="card">
      <h3>📊 Plages de vent</h3>
      ${kiteChart(kites, s)}
      <p class="note">${summary} La bande jaune correspond à ta plage de vent navigable (${s.windMin}–${s.windMax} nds, modifiable dans les réglages).</p>
    </div>` : ""}

    <p class="note">L'aile conseillée sur les fiches est celle dont la plage contient le vent prévu (la plus centrée si plusieurs conviennent). « 12+ » signifie que tu seras sous-toilé, « 6− » surtoilé.${kites.length ? "" : ` Sans aile renseignée, elle est estimée par la règle « surface ≈ 2,2 × poids / vent » sur des ailes de ${(s.sails || []).join(", ")} m².`}</p>`;

  const persist = () => ctx.store.set("settings", state.settings);
  const saveKites = (list) => {
    const sizes = [...new Set(list.map((k) => k.size))].sort((a, b) => a - b);
    state.settings = { ...state.settings, kites: list, ...(sizes.length ? { sails: sizes } : {}) };
    persist();
    renderProfile();
  };

  $("#weight").addEventListener("change", (e) => {
    const w = Number(e.target.value);
    if (w > 0) { state.settings = { ...state.settings, weight: w }; persist(); }
  });

  const form = $("#kiteForm");
  const openForm = (k) => {
    $("#kId").value = k?.id || "";
    $("#kBrand").value = k?.brand || "";
    $("#kModel").value = k?.model || "";
    $("#kYear").value = k?.year || "";
    $("#kSize").value = k?.size ?? "";
    $("#kMin").value = k?.windMin ?? "";
    $("#kMax").value = k?.windMax ?? "";
    $("#kErr").hidden = true;
    form.hidden = false;
    $("#kAdd").hidden = true;
    $("#kBrand").focus();
  };
  $("#kAdd").addEventListener("click", () => openForm(null));
  $("#kCancel").addEventListener("click", () => { form.hidden = true; $("#kAdd").hidden = false; });
  view.querySelectorAll("[data-edit]").forEach((b) => b.addEventListener("click", () =>
    openForm(kites.find((k) => k.id === b.dataset.edit))));
  view.querySelectorAll("[data-del]").forEach((b) => b.addEventListener("click", () => {
    const k = kites.find((x) => x.id === b.dataset.del);
    if (k && confirm(`Supprimer l'aile ${kiteName(k) || ""} ${fmt(k.size)} m² ?`)) saveKites(kites.filter((x) => x.id !== k.id));
  }));
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    const num = (id) => { const v = $(id).value.trim().replace(",", "."); return v === "" ? NaN : Number(v); };
    const size = num("#kSize"), windMin = num("#kMin"), windMax = num("#kMax"), year = num("#kYear");
    const err = (m) => { $("#kErr").textContent = m; $("#kErr").hidden = false; };
    if (!(size > 0)) return err("Indique la taille de l'aile.");
    if (!Number.isFinite(windMin) || !Number.isFinite(windMax)) return err("Indique la plage de vent (min et max).");
    if (windMin < 0 || windMax <= windMin) return err("Le vent max doit être supérieur au vent min.");
    if ($("#kYear").value && !(year >= 1990 && year <= new Date().getFullYear() + 1)) return err("Année invalide.");
    const kite = {
      id: $("#kId").value || Date.now().toString(36),
      brand: $("#kBrand").value.trim(), model: $("#kModel").value.trim(),
      year: Number.isFinite(year) ? year : null, size, windMin, windMax,
    };
    saveKites([...kites.filter((k) => k.id !== kite.id), kite]);
  });

  const setHome = async (home) => {
    state.settings = { ...state.settings, home };
    persist();
    $("#homeNote").textContent = "Calcul des temps de trajet…";
    await ctx.loadTravel();
    renderProfile();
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
    await ctx.locate();
    if (state.position) await setHome({ name: "ma position", ...state.position });
  });
}
