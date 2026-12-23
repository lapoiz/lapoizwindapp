// Accès en écriture au dépôt GitHub qui héberge data/spots.json.
const API = "https://api.github.com";
const TOKEN_KEY = "ghToken";
const USER_KEY = "ghUser";

function cfg() {
  return window.APP_CONFIG.github;
}

function headers(token = localStorage.getItem(TOKEN_KEY)) {
  return {
    Authorization: `Bearer ${token}`,
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
  };
}

function b64encode(str) {
  const bytes = new TextEncoder().encode(str);
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

function b64decode(b64) {
  const bin = atob(b64.replace(/\s/g, ""));
  return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
}

async function apiError(res) {
  let detail = "";
  try { detail = (await res.json()).message || ""; } catch { /* corps vide */ }
  if (res.status === 401) return new Error("Clé GitHub invalide ou expirée. Reconnecte-toi.");
  if (res.status === 403) return new Error("Cette clé n'a pas le droit d'écrire dans le dépôt (permission « Contents : Read and write » requise).");
  if (res.status === 404) return new Error("Dépôt introuvable avec cette clé. Vérifie qu'elle donne accès au dépôt " + cfg().repo + ".");
  if (res.status === 409 || res.status === 422) return new Error("Les spots ont été modifiés entre-temps. Réessaie.");
  return new Error(`Erreur GitHub ${res.status} ${detail}`);
}

export const gh = {
  get loggedIn() {
    return !!localStorage.getItem(TOKEN_KEY);
  },
  get user() {
    return localStorage.getItem(USER_KEY) || "";
  },

  async login(token) {
    token = token.trim();
    if (!token) throw new Error("Colle ta clé GitHub.");
    const { owner, repo } = cfg();
    const res = await fetch(`${API}/repos/${owner}/${repo}`, { headers: headers(token) });
    if (!res.ok) throw await apiError(res);
    const me = await fetch(`${API}/user`, { headers: headers(token) });
    const login = me.ok ? (await me.json()).login : owner;
    localStorage.setItem(TOKEN_KEY, token);
    localStorage.setItem(USER_KEY, login);
    return login;
  },

  logout() {
    localStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(USER_KEY);
  },

  async readSpots() {
    const { path } = cfg();
    const r = await this.readJson(path);
    if (!r) throw new Error("Fichier des spots introuvable.");
    return r;
  },

  // Lit un fichier JSON du dépôt ; null s'il n'existe pas encore.
  async readJson(path) {
    const { owner, repo, branch } = cfg();
    const res = await fetch(`${API}/repos/${owner}/${repo}/contents/${path}?ref=${branch}`, {
      headers: headers(), cache: "no-store",
    });
    if (res.status === 404) return null;
    if (!res.ok) throw await apiError(res);
    const file = await res.json();
    return { data: JSON.parse(b64decode(file.content)), sha: file.sha };
  },

  async writeJson(path, data, sha, message) {
    const { owner, repo, branch } = cfg();
    const res = await fetch(`${API}/repos/${owner}/${repo}/contents/${path}`, {
      method: "PUT",
      headers: { ...headers(), "Content-Type": "application/json" },
      body: JSON.stringify({ message, branch, ...(sha ? { sha } : {}), content: b64encode(JSON.stringify(data, null, 1) + "\n") }),
    });
    if (!res.ok) throw await apiError(res);
  },

  // Relit la version en ligne, applique la modification puis enregistre (évite d'écraser un changement récent).
  async update(mutate, message) {
    const { path } = cfg();
    const { data, sha } = await this.readSpots();
    mutate(data);
    await this.writeJson(path, data, sha, message);
    return data;
  },
};
