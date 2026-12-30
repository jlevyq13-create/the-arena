// THE ARENA — serveur central, sans dépendance.
// Sert la plateforme (4 espaces), gère les parties et la synchronisation
// temps réel (événements serveur). Fonctionne sur Internet ou en Wi-Fi
// local sans Internet : node serveur.js  →  http://localhost:3000
const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const PORT = process.env.PORT || 3000;
const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".svg": "image/svg+xml",
};

// --- Parties (source de vérité côté serveur) ---
const FICHIER_DONNEES = path.join(__dirname, "data", "parties.json");
let parties = {};
try { parties = JSON.parse(fs.readFileSync(FICHIER_DONNEES, "utf8")) || {}; } catch (e) { parties = {}; }
const auditeurs = {}; // code -> Set de réponses SSE

function sauvegarder() {
  try {
    fs.mkdirSync(path.dirname(FICHIER_DONNEES), { recursive: true });
    const tmp = FICHIER_DONNEES + ".tmp";
    fs.writeFileSync(tmp, JSON.stringify(parties));
    fs.renameSync(tmp, FICHIER_DONNEES);
  } catch (e) { console.error("Sauvegarde impossible :", e.message); }
}
function vuePublique(p) {
  return {
    code: p.code, jeu: p.jeu, niveau: p.niveau, manches: p.manches,
    etat: p.etat, manche: p.manche, creeeLe: p.creeeLe,
    participants: p.participants.map(x => ({ id: x.id, prenom: x.prenom, points: x.points })),
  };
}
function diffuser(code) {
  const p = parties[code]; if (!p) return;
  const msg = "data: " + JSON.stringify(vuePublique(p)) + "\n\n";
  for (const res of auditeurs[code] || []) { try { res.write(msg); } catch (e) {} }
}
function json(res, statut, objet) {
  res.writeHead(statut, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(objet));
}
function corps(req) {
  return new Promise(resolve => {
    let d = ""; req.on("data", c => { d += c; if (d.length > 1e6) req.destroy(); });
    req.on("end", () => { try { resolve(JSON.parse(d || "{}")); } catch (e) { resolve({}); } });
  });
}

async function api(req, res, url) {
  if (url === "/api/sante") return json(res, 200, { ok: true, app: "THE ARENA", espaces: ["admin", "animateur", "tv", "jouer"] });

  if (url === "/api/parties" && req.method === "POST") {
    const b = await corps(req);
    let code; do { code = String(100000 + crypto.randomInt(900000)); } while (parties[code]);
    parties[code] = {
      code, jeu: String(b.jeu || "Mon Correspondant").slice(0, 60),
      niveau: ["Facile", "Intermédiaire", "Expert"].includes(b.niveau) ? b.niveau : "Facile",
      manches: Math.min(20, Math.max(1, parseInt(b.manches) || 3)),
      etat: "attente", manche: 0, creeeLe: new Date().toISOString(), participants: [],
    };
    sauvegarder();
    return json(res, 201, vuePublique(parties[code]));
  }

  const m = url.match(/^\/api\/parties\/(\d{6})(\/.*)?$/);
  if (!m) return json(res, 404, { erreur: "Route inconnue" });
  const p = parties[m[1]];
  if (!p) return json(res, 404, { erreur: "Partie introuvable. Vérifiez le code." });
  const sous = m[2] || "";

  if (sous === "" && req.method === "GET") return json(res, 200, vuePublique(p));

  if (sous === "/rejoindre" && req.method === "POST") {
    const b = await corps(req);
    const prenom = String(b.prenom || "").trim().slice(0, 24);
    if (!prenom) return json(res, 400, { erreur: "Entrez votre prénom ou pseudonyme." });
    if (p.etat === "terminee") return json(res, 409, { erreur: "Cette partie est terminée." });
    // Reconnexion : même identifiant d'appareil = même participant, points conservés.
    let part = b.appareil ? p.participants.find(x => x.appareil === b.appareil) : null;
    if (!part) {
      part = { id: crypto.randomUUID(), prenom, points: 0, appareil: b.appareil || null };
      p.participants.push(part);
    } else { part.prenom = prenom; }
    sauvegarder(); diffuser(p.code);
    return json(res, 200, { participant: { id: part.id, prenom: part.prenom, points: part.points }, partie: vuePublique(p) });
  }

  if (sous === "/controle" && req.method === "POST") {
    const b = await corps(req);
    const transitions = { demarrer: "en-cours", pause: "pause", reprendre: "en-cours", terminer: "terminee", manche: null };
    if (!(b.action in transitions)) return json(res, 400, { erreur: "Action inconnue" });
    if (b.action === "manche") { p.manche = Math.min(p.manches, p.manche + 1); p.etat = "en-cours"; }
    else {
      p.etat = transitions[b.action];
      if (b.action === "demarrer" && p.manche === 0) p.manche = 1;
    }
    sauvegarder(); diffuser(p.code);
    return json(res, 200, vuePublique(p));
  }

  if (sous === "/retirer" && req.method === "POST") {
    const b = await corps(req);
    p.participants = p.participants.filter(x => x.id !== b.participant);
    sauvegarder(); diffuser(p.code);
    return json(res, 200, vuePublique(p));
  }

  if (sous === "/evenements" && req.method === "GET") {
    res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive" });
    res.write("data: " + JSON.stringify(vuePublique(p)) + "\n\n");
    (auditeurs[p.code] = auditeurs[p.code] || new Set()).add(res);
    const battement = setInterval(() => { try { res.write(": battement\n\n"); } catch (e) {} }, 25000);
    req.on("close", () => { clearInterval(battement); auditeurs[p.code].delete(res); });
    return;
  }
  return json(res, 404, { erreur: "Route inconnue" });
}

const serveur = http.createServer((req, res) => {
  const url = decodeURIComponent((req.url || "/").split("?")[0]);
  if (url.startsWith("/api/")) { api(req, res, url).catch(e => json(res, 500, { erreur: e.message })); return; }
  // Les 4 espaces sont des routes de la même plateforme (une seule application).
  const ESPACES = ["/", "/admin", "/animateur", "/tv", "/jouer", "/participant"];
  const relatif = ESPACES.includes(url) ? "index.html" : url.replace(/^\/+/, "");
  if (relatif.startsWith("data/")) { res.writeHead(403).end("Interdit"); return; }
  const fichier = path.join(__dirname, relatif);
  if (!fichier.startsWith(__dirname)) { res.writeHead(403).end("Interdit"); return; }
  fs.readFile(fichier, (err, contenu) => {
    if (err) { res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" }).end("Introuvable"); return; }
    res.writeHead(200, { "Content-Type": TYPES[path.extname(fichier)] || "application/octet-stream" });
    res.end(contenu);
  });
});

serveur.listen(PORT, () => {
  console.log("THE ARENA est en ligne : http://localhost:" + PORT);
});
