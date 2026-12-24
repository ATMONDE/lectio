// Rapport de plantage, envoyé par l'application sur demande de l'utilisateur
// (bouton « Envoyer le rapport » après un arrêt forcé de l'onglet).
// Il ne contient que des informations techniques — étape en cours, dernières
// étapes, appareil — jamais le contenu d'un document. Il est seulement écrit
// dans les journaux du serveur (Vercel), pour que le développeur trouve la
// cause ; rien n'est stocké ailleurs.
const MAX_FIELD = 300;

function clean(value) {
  return String(value ?? "")
    .replace(/[\u0000-\u001f]+/g, " ")
    .slice(0, MAX_FIELD);
}

module.exports = (req, res) => {
  if (req.method !== "POST") {
    res.statusCode = 405;
    res.setHeader("Allow", "POST");
    return res.end();
  }
  // Seule l'application elle-même envoie des rapports, et ils sont petits.
  const site = req.headers["sec-fetch-site"];
  if ((site && site !== "same-origin") || Number(req.headers["content-length"] || 0) > 8192) {
    res.statusCode = 403;
    return res.end();
  }
  let body = req.body;
  if (typeof body === "string") {
    try {
      body = JSON.parse(body);
    } catch {
      body = {};
    }
  }
  body = body && typeof body === "object" ? body : {};
  const report = {
    step: clean(body.step),
    trail: Array.isArray(body.trail) ? body.trail.slice(-12).map(clean) : [],
    ua: clean(body.ua),
    screen: clean(body.screen),
    memory: clean(body.memory),
    safeMode: Boolean(body.safeMode),
    version: clean(body.version),
    at: new Date().toISOString(),
  };
  console.log("LECTIO_REPORT " + JSON.stringify(report));
  res.statusCode = 204;
  res.end();
};
