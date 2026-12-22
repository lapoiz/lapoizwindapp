// Configuration de l'application.
window.APP_CONFIG = {
  // Source des spots : fichier local généré depuis l'Excel, ou URL d'un script Google (phase Google Sheets).
  dataUrl: "data/spots.json",
  // Plage de vent par défaut (nœuds), modifiable dans les réglages de l'app.
  windMin: 13,
  windMax: 40,
  // Durée de validité du cache des prévisions (minutes).
  forecastTtlMinutes: 60,
  // Dépôt GitHub où l'administration enregistre les spots.
  github: { owner: "lapoiz", repo: "lapoizwindapp", branch: "main", path: "data/spots.json" },
};
