// THE ARENA — petit serveur statique, sans dépendance.
// Usage : node serveur.js  (puis ouvrir http://localhost:3000)
const http = require("http");
const fs = require("fs");
const path = require("path");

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

const serveur = http.createServer((req, res) => {
  const url = decodeURIComponent((req.url || "/").split("?")[0]);
  if (url === "/api/sante") {
    res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({ ok: true, app: "THE ARENA", espaces: ["admin", "animateur", "tv", "jouer"] }));
    return;
  }
  // Les 4 espaces sont des routes de la même plateforme (une seule application).
  const ESPACES = ["/", "/admin", "/animateur", "/tv", "/jouer", "/participant"];
  const relatif = ESPACES.includes(url) ? "index.html" : url.replace(/^\/+/, "");
  const fichier = path.join(__dirname, relatif);
  if (!fichier.startsWith(__dirname)) {
    res.writeHead(403).end("Interdit");
    return;
  }
  fs.readFile(fichier, (err, contenu) => {
    if (err) {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" }).end("Introuvable");
      return;
    }
    res.writeHead(200, { "Content-Type": TYPES[path.extname(fichier)] || "application/octet-stream" });
    res.end(contenu);
  });
});

serveur.listen(PORT, () => {
  console.log("THE ARENA est en ligne : http://localhost:" + PORT);
});
