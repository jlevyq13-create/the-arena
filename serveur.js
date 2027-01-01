// THE ARENA — serveur central.
// Sert la plateforme (espaces admin, utilisateur, animateur, télévision,
// participant), gère les sessions et la synchronisation temps réel
// (événements serveur). Fonctionne sur Internet ou en Wi-Fi local sans
// Internet : node serveur.js  →  http://localhost:3000
// Stockage : fichiers data/*.json par défaut (mode local). Si la variable
// d'environnement DATABASE_URL est présente (ex. Neon Postgres gratuit,
// chaîne de connexion secrète définie dans les réglages de l'hébergeur,
// jamais dans le code), comptes et sessions sont aussi sauvegardés dans
// Postgres et survivent aux redéploiements sur disque éphémère.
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
// Sur un hébergeur (Render…), pointer ARENA_DATA_DIR vers un disque
// persistant : sinon chaque redéploiement/redémarrage efface les parties.
const FICHIER_DONNEES = path.join(process.env.ARENA_DATA_DIR || path.join(__dirname, "data"), "parties.json");
const DEMARRE_LE = new Date().toISOString();
let parties = {};
try { parties = JSON.parse(fs.readFileSync(FICHIER_DONNEES, "utf8")) || {}; } catch (e) { parties = {}; }
const auditeurs = {}; // code -> Set de réponses SSE

// --- Stockage en dur optionnel : Postgres (Neon) via DATABASE_URL ---
// Table simple clé/valeur JSONB : arena_etat(cle, valeur). Les clés sont
// "parties" et "comptes". Écritures sérialisées (file de promesses) pour
// éviter les courses. Sans DATABASE_URL : aucun changement, mode fichier
// local / Wi-Fi sans Internet. Si la connexion échoue au démarrage, on
// journalise et on continue en mode fichier SANS écrire dans la base
// (pour ne jamais écraser des données durables avec un état vide).
let poolPg = null;
let stockageDurable = false;
let fileEcritures = Promise.resolve();
function ecrireDurable(cle, objet) {
  if (!poolPg || !stockageDurable) return;
  const texte = JSON.stringify(objet);
  fileEcritures = fileEcritures.then(async () => {
    // Nouvelles tentatives automatiques en cas d'échec d'écriture.
    for (let essai = 0; essai < 3; essai++) {
      try {
        await poolPg.query(
          "INSERT INTO arena_etat (cle, valeur) VALUES ($1, $2::jsonb) " +
          "ON CONFLICT (cle) DO UPDATE SET valeur = EXCLUDED.valeur",
          [cle, texte]);
        return;
      } catch (e) {
        if (essai === 2) console.error("Sauvegarde Postgres (" + cle + ") impossible :", e.message);
        else await new Promise(r => setTimeout(r, 500 * (essai + 1)));
      }
    }
  });
}
async function chargerEtatDurable() {
  const urlBase = process.env.DATABASE_URL;
  if (!urlBase) { console.log("Stockage : fichiers locaux (DATABASE_URL absent)."); return; }
  try {
    const { Pool } = require("pg");
    let ssl = { rejectUnauthorized: false }; // Neon exige TLS
    try {
      const hote = new URL(urlBase).hostname;
      if (hote === "localhost" || hote === "127.0.0.1") ssl = false;
    } catch (e) {}
    poolPg = new Pool({ connectionString: urlBase, ssl, max: 4,
      connectionTimeoutMillis: 10000 });
    poolPg.on("error", e => console.error("Erreur Postgres :", e.message));
    await poolPg.query("CREATE TABLE IF NOT EXISTS arena_etat (" +
      "cle text PRIMARY KEY, valeur jsonb NOT NULL)");
    const r = await poolPg.query("SELECT cle, valeur FROM arena_etat");
    const lignes = {};
    for (const ligne of r.rows) lignes[ligne.cle] = ligne.valeur;
    if (lignes.parties && typeof lignes.parties === "object") parties = lignes.parties;
    if (lignes.comptes && typeof lignes.comptes === "object") {
      comptes = lignes.comptes;
      if (!Array.isArray(comptes.utilisateurs)) comptes.utilisateurs = [];
      if (!comptes.sessions) comptes.sessions = {};
      normaliserLimites(); normaliserPrix();
    }
    if (lignes.devinettes && Array.isArray(lignes.devinettes.questions)) {
      const fusion = fusionnerBanque(lignes.devinettes.questions,
        lignes.devinettes.nettoyageDoublons === DEVINETTES_NETTOYAGE_DOUBLONS);
      banqueDevinettes = fusion.questions;
      nettoyageDoublonsDevinettesFait = true;
    }
    if (lignes.cadenas && Array.isArray(lignes.cadenas.desactives))
      cadenasDesactives = new Set(lignes.cadenas.desactives.filter(id =>
        CADENAS_BANQUE.some(x => x.id === id)));
    stockageDurable = true;
    // Amorçage : si la base est neuve, y déposer l'état actuel (fichiers).
    if (!lignes.parties) ecrireDurable("parties", parties);
    if (!lignes.comptes) ecrireDurable("comptes", comptes);
    // Banque de devinettes : déposer l'état fusionné (les 20 nouvelles
    // en attente y entrent dès le premier démarrage après déploiement).
    ecrireDurable("devinettes", { questions: banqueDevinettes,
      nettoyageDoublons: DEVINETTES_NETTOYAGE_DOUBLONS });
    ecrireDurable("cadenas", { desactives: [...cadenasDesactives] });
    console.log("Stockage : Postgres durable (DATABASE_URL présent) — " +
      Object.keys(parties).length + " session(s), " +
      comptes.utilisateurs.length + " compte(s) chargés.");
  } catch (e) {
    console.error("Connexion Postgres impossible, mode fichier local :", e.message);
    if (poolPg) { try { await poolPg.end(); } catch (e2) {} }
    poolPg = null; stockageDurable = false;
  }
}

function sauvegarder() {
  try {
    fs.mkdirSync(path.dirname(FICHIER_DONNEES), { recursive: true });
    const tmp = FICHIER_DONNEES + ".tmp";
    fs.writeFileSync(tmp, JSON.stringify(parties));
    fs.renameSync(tmp, FICHIER_DONNEES);
  } catch (e) { console.error("Sauvegarde impossible :", e.message); }
  ecrireDurable("parties", parties);
}

// --- Comptes utilisateurs et propriétaire (rôles distincts, côté serveur) ---
// Les mots de passe ne sont jamais stockés en clair : empreinte scrypt salée.
// Un utilisateur ordinaire ne peut jamais devenir administrateur : le rôle
// n'est jamais lu depuis la requête, il est fixé à la création du compte.
const FICHIER_COMPTES = path.join(process.env.ARENA_DATA_DIR || path.join(__dirname, "data"), "comptes.json");
let comptes = { utilisateurs: [], sessions: {} };
try { comptes = JSON.parse(fs.readFileSync(FICHIER_COMPTES, "utf8")) || comptes; } catch (e) {}
if (!Array.isArray(comptes.utilisateurs)) comptes.utilisateurs = [];
if (!comptes.sessions) comptes.sessions = {};
// --- Plans gratuit / premium (décision de Jean, 2027-01-01) ---
// Le jeu est gratuit pour un animateur qui joue avec 10 personnes
// maximum ; au-delà, il doit payer un frais (prix à déterminer par
// Jean, paiement en ligne plus tard) pour couvrir l'hébergement.
// Chaque compte a un plan, « gratuit » par défaut, « premium » sinon.
// Le propriétaire/administrateur est illimité. Le plan vit côté serveur
// (durable Neon, dans l'objet comptes) et n'est JAMAIS lu depuis une
// requête d'utilisateur : même protection que le rôle, seul
// l'administrateur peut basculer un compte (route /api/admin/plan).
// Limites du gratuit, réglables par l'administrateur sans toucher au
// code (route /api/admin/limites) : participants par session, et
// sessions actives en même temps (choix simple à valider par Jean :
// 1 session active à la fois en gratuit, il faut terminer sa session
// avant d'en créer une autre ; premium illimité).
const LIMITES_DEFAUT = { participantsGratuit: 10, sessionsActivesGratuit: 1 };
function normaliserLimites() {
  const l = (comptes.limites && typeof comptes.limites === "object") ? comptes.limites : {};
  const borner = (v, defaut, max) => {
    const n = parseInt(v);
    return Number.isFinite(n) ? Math.min(max, Math.max(1, n)) : defaut;
  };
  comptes.limites = {
    participantsGratuit: borner(l.participantsGratuit, LIMITES_DEFAUT.participantsGratuit, 1000),
    sessionsActivesGratuit: borner(l.sessionsActivesGratuit, LIMITES_DEFAUT.sessionsActivesGratuit, 100),
  };
}
normaliserLimites();
// Prix premium décidés par Jean (2027-01-01, exemple-modèle) : 5 $ par
// mois, 45 $ pour l'année complète (réduction annuelle). Modifiables
// par le propriétaire dans l'espace administrateur, sans toucher au code.
const PRIX_DEFAUT = { mensuel: 5, annuel: 45 };
function normaliserPrix() {
  const p = (comptes.prix && typeof comptes.prix === "object") ? comptes.prix : {};
  const borner = (v, defaut) => {
    const n = Number(v);
    return Number.isFinite(n) && n >= 0 ? Math.min(10000, Math.round(n * 100) / 100) : defaut;
  };
  comptes.prix = { mensuel: borner(p.mensuel, PRIX_DEFAUT.mensuel),
    annuel: borner(p.annuel, PRIX_DEFAUT.annuel) };
}
normaliserPrix();
function prixPremium() { normaliserPrix(); return { ...comptes.prix }; }
function limitesPlan() { normaliserLimites(); return { ...comptes.limites }; }

// --- Banque de devinettes côté serveur (directives de Jean, 2027-01-01) ---
// 98 questions : 78 anciennes + les 20 nouvelles de logique de Jean,
// EN ATTENTE d'approbation. Nettoyage des doublons décidé par Jean
// (2027-01-01, « pas de doublon : garder ce qui est mieux écrit et
// avec plus de logique ») : 12 perdantes passent à l'état « refusee »
// (jamais tirées en partie, réapprouvables dans l'admin), il reste
// 66 anciennes approuvées par défaut + 20 en attente. Le nettoyage
// s'applique UNE fois aux états déjà stockés (production Neon incluse)
// grâce au marqueur nettoyageDoublons : ensuite, les décisions de
// Jean dans l'admin (y compris réapprouver une refusée) sont
// respectées au redémarrage. Seules les questions APPROUVÉES peuvent
// être tirées en partie : tirage et mélange des choix côté serveur.
// État et modifications persistent dans la base (Neon en production,
// fichier data/devinettes.json en local), avec nouvelles tentatives
// d'écriture. Aucune question n'est supprimée définitivement.
const DEVINETTES_CATEGORIES = ["Amusantes","Logique","Pièges","Animaux","Objets","Nature","Réflexion","Vocabulaire et jeux de mots","Calcul mental","Culture générale","Liens de famille"];
const DEVINETTES_GRAINE = [{"id": "b1", "titre": "", "c": 0, "n": 0, "q": "Qu’est-ce qui a des dents mais ne mord jamais ?", "o": ["Un peigne", "Un chien", "Un requin", "Un crocodile"], "bonne": 0, "explication": "", "etat": "approuvee"}, {"id": "b2", "titre": "", "c": 0, "n": 0, "q": "Qu’est-ce qui a un chapeau mais pas de tête ?", "o": ["Un champignon", "Un cowboy", "Un magicien", "Un épouvantail"], "bonne": 0, "explication": "", "etat": "approuvee"}, {"id": "b3", "titre": "", "c": 0, "n": 1, "q": "Qu’est-ce qui monte et descend sans bouger de place ?", "o": ["Un escalier", "Un ascenseur", "Un ballon", "Un yoyo"], "bonne": 0, "explication": "", "etat": "approuvee"}, {"id": "b4", "titre": "", "c": 0, "n": 1, "q": "Qu’est-ce qui court sans avoir de jambes ?", "o": ["L’eau du robinet", "Un fauteuil", "Une statue", "Un rocher"], "bonne": 0, "explication": "", "etat": "approuvee"}, {"id": "b5", "titre": "", "c": 0, "n": 2, "q": "Qu’est-ce qui grandit quand on lui enlève de la matière ?", "o": ["Un trou", "Un gâteau", "Une bougie", "Un crayon"], "bonne": 0, "explication": "", "etat": "approuvee"}, {"id": "b6", "titre": "", "c": 0, "n": 2, "q": "Qu’est-ce qu’on brise simplement en prononçant son nom ?", "o": ["Le silence", "Le verre", "Un miroir", "La glace"], "bonne": 0, "explication": "", "etat": "approuvee"}, {"id": "b7", "titre": "", "c": 1, "n": 0, "q": "Léa est plus grande que Max, Max plus grand que Zoé. Qui est le plus petit ?", "o": ["Zoé", "Max", "Léa", "Ils sont égaux"], "bonne": 0, "explication": "", "etat": "refusee"}, {"id": "b8", "titre": "", "c": 1, "n": 0, "q": "Nous sommes mercredi. Quel jour sera-t-il dans 2 jours ?", "o": ["Vendredi", "Jeudi", "Samedi", "Dimanche"], "bonne": 0, "explication": "", "etat": "approuvee"}, {"id": "b9", "titre": "", "c": 1, "n": 1, "q": "Un père a 4 filles et chaque fille a 1 frère. Combien d’enfants ?", "o": ["5", "8", "4", "9"], "bonne": 0, "explication": "", "etat": "refusee"}, {"id": "b10", "titre": "", "c": 1, "n": 1, "q": "Si avant-hier était jeudi, quel jour sera demain ?", "o": ["Dimanche", "Samedi", "Lundi", "Vendredi"], "bonne": 0, "explication": "", "etat": "refusee"}, {"id": "b11", "titre": "", "c": 1, "n": 2, "q": "3 chats attrapent 3 souris en 3 minutes. Combien de chats pour 100 souris en 100 minutes ?", "o": ["3", "100", "33", "300"], "bonne": 0, "explication": "", "etat": "refusee"}, {"id": "b12", "titre": "", "c": 1, "n": 2, "q": "Combien de fois peut-on soustraire 5 de 25 ?", "o": ["1 seule fois", "5 fois", "4 fois", "25 fois"], "bonne": 0, "explication": "", "etat": "approuvee"}, {"id": "b13", "titre": "", "c": 2, "n": 0, "q": "Qu’est-ce qui pèse le plus : 1 kg de plumes ou 1 kg de fer ?", "o": ["Ils pèsent autant", "Le fer", "Les plumes", "Impossible à savoir"], "bonne": 0, "explication": "", "etat": "approuvee"}, {"id": "b14", "titre": "", "c": 2, "n": 0, "q": "De quelle couleur est le cheval blanc d’Henri IV ?", "o": ["Blanc", "Noir", "Brun", "Gris"], "bonne": 0, "explication": "", "etat": "approuvee"}, {"id": "b15", "titre": "", "c": 2, "n": 1, "q": "Dans une course, tu dépasses le 2e. À quelle place es-tu ?", "o": ["2e", "1er", "3e", "Dernier"], "bonne": 0, "explication": "", "etat": "refusee"}, {"id": "b16", "titre": "", "c": 2, "n": 1, "q": "Combien de mois de l’année ont au moins 28 jours ?", "o": ["12", "1", "2", "11"], "bonne": 0, "explication": "", "etat": "approuvee"}, {"id": "b17", "titre": "", "c": 2, "n": 2, "q": "Un fermier a 17 moutons. Tous sauf 9 s’enfuient. Combien en reste-t-il ?", "o": ["9", "8", "17", "26"], "bonne": 0, "explication": "", "etat": "refusee"}, {"id": "b18", "titre": "", "c": 2, "n": 2, "q": "Un avion s’écrase sur une frontière. Où enterre-t-on les survivants ?", "o": ["On ne les enterre pas", "Dans le 1er pays", "Dans le 2e pays", "Sur la frontière"], "bonne": 0, "explication": "", "etat": "approuvee"}, {"id": "b19", "titre": "", "c": 3, "n": 0, "q": "Quel animal porte sa maison sur son dos ?", "o": ["L’escargot", "La souris", "Le lapin", "Le renard"], "bonne": 0, "explication": "", "etat": "approuvee"}, {"id": "b20", "titre": "", "c": 3, "n": 0, "q": "Quel animal dit « meuh » ?", "o": ["La vache", "Le mouton", "La chèvre", "Le cheval"], "bonne": 0, "explication": "", "etat": "approuvee"}, {"id": "b21", "titre": "", "c": 3, "n": 1, "q": "Quel mammifère peut vraiment voler ?", "o": ["La chauve-souris", "L’autruche", "Le pingouin", "L’écureuil roux"], "bonne": 0, "explication": "", "etat": "approuvee"}, {"id": "b22", "titre": "", "c": 3, "n": 1, "q": "Quel oiseau peut voler à reculons ?", "o": ["Le colibri", "L’aigle", "Le pigeon", "Le hibou"], "bonne": 0, "explication": "", "etat": "approuvee"}, {"id": "b23", "titre": "", "c": 3, "n": 2, "q": "Combien de cœurs possède une pieuvre ?", "o": ["3", "1", "2", "8"], "bonne": 0, "explication": "", "etat": "approuvee"}, {"id": "b24", "titre": "", "c": 3, "n": 2, "q": "Quel est le plus grand poisson actuel ?", "o": ["Le requin-baleine", "La baleine bleue", "L’orque", "Le grand requin blanc"], "bonne": 0, "explication": "", "etat": "approuvee"}, {"id": "b25", "titre": "", "c": 4, "n": 0, "q": "J’ai 2 aiguilles qui tournent, mais je ne couds pas. Qui suis-je ?", "o": ["Une horloge", "Un sapin", "Une couturière", "Un hérisson"], "bonne": 0, "explication": "", "etat": "approuvee"}, {"id": "b26", "titre": "", "c": 4, "n": 0, "q": "Je m’ouvre quand il pleut. Qui suis-je ?", "o": ["Un parapluie", "Une fenêtre", "Une valise", "Un tiroir"], "bonne": 0, "explication": "", "etat": "approuvee"}, {"id": "b27", "titre": "", "c": 4, "n": 1, "q": "J’ai des touches mais je n’ouvre aucune porte. Qui suis-je ?", "o": ["Un clavier", "Une clé", "Une serrure", "Une poignée"], "bonne": 0, "explication": "", "etat": "approuvee"}, {"id": "b28", "titre": "", "c": 4, "n": 1, "q": "Plus je sèche, plus je suis mouillée. Qui suis-je ?", "o": ["Une serviette", "Une éponge de mer", "La pluie", "Une rivière"], "bonne": 0, "explication": "", "etat": "approuvee"}, {"id": "b29", "titre": "", "c": 4, "n": 2, "q": "J’ai un goulot, mais je ne bois jamais. Qui suis-je ?", "o": ["Une bouteille", "Un verre", "Une assiette", "Une cuillère"], "bonne": 0, "explication": "", "etat": "approuvee"}, {"id": "b30", "titre": "", "c": 4, "n": 2, "q": "J’ai des villes sans maisons et des rivières sans eau. Qui suis-je ?", "o": ["Une carte", "Un désert", "Un rêve", "Une maquette"], "bonne": 0, "explication": "", "etat": "approuvee"}, {"id": "b31", "titre": "", "c": 5, "n": 0, "q": "Qu’est-ce qui brille dans le ciel le jour ?", "o": ["Le Soleil", "Un réverbère", "Un phare", "Une luciole"], "bonne": 0, "explication": "", "etat": "approuvee"}, {"id": "b32", "titre": "", "c": 5, "n": 0, "q": "Qu’est-ce qui tombe des nuages sous forme de flocons ?", "o": ["La neige", "La pluie", "La rosée", "La brume"], "bonne": 0, "explication": "", "etat": "approuvee"}, {"id": "b33", "titre": "", "c": 5, "n": 1, "q": "Qu’est-ce qui apparaît avec 7 couleurs après la pluie ?", "o": ["L’arc-en-ciel", "L’éclair", "La brume", "La Lune"], "bonne": 0, "explication": "", "etat": "approuvee"}, {"id": "b34", "titre": "", "c": 5, "n": 1, "q": "Qu’est-ce qui souffle sans avoir de bouche ?", "o": ["Le vent", "Un volcan endormi", "La marée", "Un glacier"], "bonne": 0, "explication": "", "etat": "refusee"}, {"id": "b35", "titre": "", "c": 5, "n": 2, "q": "Quelle planète est la plus proche du Soleil ?", "o": ["Mercure", "Vénus", "Mars", "La Terre"], "bonne": 0, "explication": "", "etat": "approuvee"}, {"id": "b36", "titre": "", "c": 5, "n": 2, "q": "Quel gaz les plantes absorbent-elles pendant la photosynthèse ?", "o": ["Le dioxyde de carbone", "L’oxygène", "L’azote", "L’hélium"], "bonne": 0, "explication": "", "etat": "approuvee"}, {"id": "b37", "titre": "", "c": 6, "n": 0, "q": "Qu’est-ce qui est à toi mais que les autres utilisent le plus ?", "o": ["Ton prénom", "Ta brosse à dents", "Ton lit", "Tes chaussures"], "bonne": 0, "explication": "", "etat": "approuvee"}, {"id": "b38", "titre": "", "c": 6, "n": 0, "q": "Qu’est-ce qui augmente toujours et ne diminue jamais ?", "o": ["L’âge", "La taille", "Le poids", "La température"], "bonne": 0, "explication": "", "etat": "approuvee"}, {"id": "b39", "titre": "", "c": 6, "n": 1, "q": "Plus on en prend, plus on en laisse derrière soi. Quoi ?", "o": ["Des pas", "Des photos", "Des repas", "Des notes"], "bonne": 0, "explication": "", "etat": "approuvee"}, {"id": "b40", "titre": "", "c": 6, "n": 1, "q": "Qu’est-ce qu’on peut tenir sans jamais le toucher avec les mains ?", "o": ["Une promesse", "Une valise", "Un ballon", "Un crayon"], "bonne": 0, "explication": "", "etat": "approuvee"}, {"id": "b41", "titre": "", "c": 6, "n": 2, "q": "On me jette pour m’utiliser et on me remonte ensuite. Qui suis-je ?", "o": ["Une ancre", "Un ballon", "Un journal", "Une allumette"], "bonne": 0, "explication": "", "etat": "approuvee"}, {"id": "b42", "titre": "", "c": 6, "n": 2, "q": "Qu’est-ce qui passe devant le Soleil sans faire d’ombre ?", "o": ["Le vent", "Un avion", "Un nuage", "Un oiseau"], "bonne": 0, "explication": "", "etat": "approuvee"}, {"id": "b43", "titre": "", "c": 7, "n": 0, "q": "Quel mot désigne le contraire de « chaud » ?", "o": ["Froid", "Tiède", "Brûlant", "Doux"], "bonne": 0, "explication": "", "etat": "approuvee"}, {"id": "b44", "titre": "", "c": 7, "n": 0, "q": "Quelle lettre termine l’alphabet ?", "o": ["Z", "Y", "X", "A"], "bonne": 0, "explication": "", "etat": "refusee"}, {"id": "b45", "titre": "", "c": 7, "n": 1, "q": "Quel mot se lit pareil à l’envers ?", "o": ["Radar", "Route", "Ballon", "Lune"], "bonne": 0, "explication": "", "etat": "approuvee"}, {"id": "b46", "titre": "", "c": 7, "n": 1, "q": "Quelle est la 1re lettre de « l’alphabet » ?", "o": ["L", "A", "B", "P"], "bonne": 0, "explication": "", "etat": "approuvee"}, {"id": "b47", "titre": "", "c": 7, "n": 2, "q": "Quel mot obtient-on en remplaçant le « P » de « poule » par un « B » ?", "o": ["Boule", "Bulle", "Balle", "Bol"], "bonne": 0, "explication": "", "etat": "approuvee"}, {"id": "b48", "titre": "", "c": 7, "n": 2, "q": "Combien de lettres y a-t-il dans « la réponse » ?", "o": ["9", "1", "8", "10"], "bonne": 0, "explication": "", "etat": "approuvee"}, {"id": "b49", "titre": "", "c": 8, "n": 0, "q": "5 + 7 = ?", "o": ["12", "11", "13", "14"], "bonne": 0, "explication": "", "etat": "approuvee"}, {"id": "b50", "titre": "", "c": 8, "n": 0, "q": "3 × 4 = ?", "o": ["12", "7", "10", "14"], "bonne": 0, "explication": "", "etat": "approuvee"}, {"id": "b51", "titre": "", "c": 8, "n": 1, "q": "25 + 17 − 10 = ?", "o": ["32", "42", "22", "34"], "bonne": 0, "explication": "", "etat": "approuvee"}, {"id": "b52", "titre": "", "c": 8, "n": 1, "q": "La moitié de 90, plus 5 = ?", "o": ["50", "45", "55", "95"], "bonne": 0, "explication": "", "etat": "approuvee"}, {"id": "b53", "titre": "", "c": 8, "n": 2, "q": "5 + 3 × 4 = ?", "o": ["17", "32", "23", "12"], "bonne": 0, "explication": "", "etat": "approuvee"}, {"id": "b54", "titre": "", "c": 8, "n": 2, "q": "Quel est 25 % de 25 % de 160 ?", "o": ["10", "40", "80", "16"], "bonne": 0, "explication": "", "etat": "approuvee"}, {"id": "b55", "titre": "", "c": 9, "n": 0, "q": "Quelle est la capitale du Canada ?", "o": ["Ottawa", "Toronto", "Montréal", "Vancouver"], "bonne": 0, "explication": "", "etat": "approuvee"}, {"id": "b56", "titre": "", "c": 9, "n": 0, "q": "Combien de côtés a un triangle ?", "o": ["3", "4", "5", "6"], "bonne": 0, "explication": "", "etat": "approuvee"}, {"id": "b57", "titre": "", "c": 9, "n": 1, "q": "Quelle est la langue officielle du Brésil ?", "o": ["Le portugais", "L’espagnol", "Le français", "L’italien"], "bonne": 0, "explication": "", "etat": "approuvee"}, {"id": "b58", "titre": "", "c": 9, "n": 1, "q": "En quelle année Haïti a-t-elle proclamé son indépendance ?", "o": ["1804", "1789", "1825", "1915"], "bonne": 0, "explication": "", "etat": "approuvee"}, {"id": "b59", "titre": "", "c": 9, "n": 2, "q": "Quel est le plus petit pays du monde par sa superficie ?", "o": ["Le Vatican", "Monaco", "Saint-Marin", "Nauru"], "bonne": 0, "explication": "", "etat": "approuvee"}, {"id": "b60", "titre": "", "c": 9, "n": 2, "q": "Qui a peint La Joconde ?", "o": ["Léonard de Vinci", "Michel-Ange", "Raphaël", "Claude Monet"], "bonne": 0, "explication": "", "etat": "approuvee"}, {"id": "f1", "titre": "", "c": 10, "n": 0, "q": "Qui est le frère de mon père ?", "o": ["Mon oncle", "Mon cousin", "Mon neveu", "Mon grand-père"], "bonne": 0, "explication": "", "etat": "approuvee"}, {"id": "f2", "titre": "", "c": 10, "n": 0, "q": "Qui est la mère de ma mère ?", "o": ["Ma grand-mère", "Ma tante", "Ma cousine", "Ma sœur"], "bonne": 0, "explication": "", "etat": "approuvee"}, {"id": "f3", "titre": "", "c": 10, "n": 0, "q": "Qui est la fille de mon oncle ?", "o": ["Ma cousine", "Ma sœur", "Ma nièce", "Ma tante"], "bonne": 0, "explication": "", "etat": "refusee"}, {"id": "f4", "titre": "", "c": 10, "n": 0, "q": "Qui est le fils de ma sœur ?", "o": ["Mon neveu", "Mon cousin", "Mon oncle", "Mon petit-fils"], "bonne": 0, "explication": "", "etat": "refusee"}, {"id": "f5", "titre": "", "c": 10, "n": 0, "q": "Qui est la sœur de ma mère ?", "o": ["Ma tante", "Ma cousine", "Ma nièce", "Ma grand-mère"], "bonne": 0, "explication": "", "etat": "approuvee"}, {"id": "f6", "titre": "", "c": 10, "n": 0, "q": "Qui est la fille de mon fils ?", "o": ["Ma petite-fille", "Ma nièce", "Ma fille", "Ma cousine"], "bonne": 0, "explication": "", "etat": "approuvee"}, {"id": "f7", "titre": "", "c": 10, "n": 1, "q": "Qui est le fils unique de mon grand-père paternel ?", "o": ["Mon père", "Mon oncle", "Mon frère", "Mon cousin"], "bonne": 0, "explication": "", "etat": "approuvee"}, {"id": "f8", "titre": "", "c": 10, "n": 1, "q": "Qui est le mari de ma fille ?", "o": ["Mon gendre", "Mon beau-frère", "Mon neveu", "Mon cousin"], "bonne": 0, "explication": "", "etat": "approuvee"}, {"id": "f9", "titre": "", "c": 10, "n": 1, "q": "Qui est le frère de ma grand-mère ?", "o": ["Mon grand-oncle", "Mon oncle", "Mon cousin", "Mon grand-père"], "bonne": 0, "explication": "", "etat": "approuvee"}, {"id": "f10", "titre": "", "c": 10, "n": 1, "q": "Qui est la fille de la sœur de mon père ?", "o": ["Ma cousine", "Ma nièce", "Ma tante", "Ma demi-sœur"], "bonne": 0, "explication": "", "etat": "approuvee"}, {"id": "f11", "titre": "", "c": 10, "n": 1, "q": "Pour ma sœur, qui est la mère de son mari ?", "o": ["Sa belle-mère", "Sa tante", "Sa marraine", "Sa belle-sœur"], "bonne": 0, "explication": "", "etat": "approuvee"}, {"id": "f12", "titre": "", "c": 10, "n": 1, "q": "Je suis un homme et j’ai 1 seule sœur. Qui est le fils de la fille de ma mère ?", "o": ["Mon neveu", "Mon fils", "Mon cousin", "Mon frère"], "bonne": 0, "explication": "", "etat": "approuvee"}, {"id": "f13", "titre": "", "c": 10, "n": 2, "q": "Quel est mon lien avec la belle-mère de mon petit demi-frère paternel ?", "o": ["Ma mère", "Ma sœur", "Ma cousine", "Aucun lien"], "bonne": 0, "explication": "", "etat": "approuvee"}, {"id": "f14", "titre": "", "c": 10, "n": 2, "q": "Je suis un homme sans frère ni sœur. Le père de cet homme est le fils de mon père. Qui est cet homme ?", "o": ["Mon fils", "Moi-même", "Mon neveu", "Mon père"], "bonne": 0, "explication": "", "etat": "refusee"}, {"id": "f15", "titre": "", "c": 10, "n": 2, "q": "Je suis une femme. Qui est la mère de la fille de ma fille ?", "o": ["Ma fille", "Moi-même", "Ma petite-fille", "Ma mère"], "bonne": 0, "explication": "", "etat": "approuvee"}, {"id": "f16", "titre": "", "c": 10, "n": 2, "q": "Quel est mon lien de sang avec la grand-mère maternelle de mon demi-frère paternel ?", "o": ["Aucun lien de sang", "C’est ma grand-mère", "C’est ma tante", "C’est ma grand-tante"], "bonne": 0, "explication": "", "etat": "approuvee"}, {"id": "f17", "titre": "", "c": 10, "n": 2, "q": "Mon mari est fils unique. Qui est l’épouse du fils de ma belle-mère ?", "o": ["Moi-même", "Ma belle-sœur", "Ma sœur", "Ma mère"], "bonne": 0, "explication": "", "etat": "approuvee"}, {"id": "f18", "titre": "", "c": 10, "n": 2, "q": "Je suis un homme et ma femme est fille unique. Qui est le gendre de ma belle-mère ?", "o": ["Moi-même", "Mon beau-frère", "Mon beau-père", "Mon fils"], "bonne": 0, "explication": "", "etat": "refusee"}, {"id": "j1", "titre": "LA COURSE DES CHAMPIONS", "c": 1, "n": 0, "q": "Dans une course, tu dépasses le participant qui occupe la deuxième position. Quelle est maintenant ta position ?", "o": ["Première", "Deuxième", "Troisième", "Quatrième"], "bonne": 1, "explication": "Tu prends la place du deuxième.", "etat": "attente", "source": "Jean, 2027-01-01"}, {"id": "j2", "titre": "LES TROIS GÉNÉRATIONS", "c": 6, "n": 1, "q": "Deux pères et deux fils vont manger au restaurant. Pourtant, ils ne sont que trois personnes. Comment est-ce possible ?", "o": ["L’un est leur ami.", "Il y a un grand-père, son fils et son petit-fils.", "L’un est un serveur.", "Ils sont deux frères et un cousin."], "bonne": 1, "explication": "Il s’agit du grand-père, du père et du petit-fils.", "etat": "attente", "source": "Jean, 2027-01-01"}, {"id": "j3", "titre": "LE TRÉSOR CACHÉ", "c": 1, "n": 2, "q": "Un trésor est caché dans l’une des trois boîtes A, B ou C.\n\nBoîte A : Le trésor est ici.\nBoîte B : Le trésor n’est pas dans A.\nBoîte C : Le trésor n’est pas dans C.\n\nUne seule inscription est vraie. Où se trouve le trésor ?", "o": ["A", "B", "C", "Impossible à savoir"], "bonne": 2, "explication": "Si le trésor est dans C, seule l’inscription B est vraie.", "etat": "attente", "source": "Jean, 2027-01-01"}, {"id": "j4", "titre": "LES QUATRE CHAISES", "c": 1, "n": 1, "q": "Sophie, Paul, Marie et Jean sont assis sur quatre chaises alignées.\n\nSophie est à gauche de Paul.\nPaul est à gauche de Marie.\nJean est à droite de Marie.\n\nQui occupe la deuxième chaise en partant de la gauche ?", "o": ["Sophie", "Paul", "Marie", "Jean"], "bonne": 1, "explication": "L’ordre est Sophie, Paul, Marie, Jean.", "etat": "attente", "source": "Jean, 2027-01-01"}, {"id": "j5", "titre": "LE JOUR MYSTÉRIEUX", "c": 1, "n": 1, "q": "Si avant-hier était le jour qui précède dimanche, quel jour serons-nous demain ?", "o": ["Lundi", "Mardi", "Mercredi", "Jeudi"], "bonne": 1, "explication": "Avant-hier était samedi, aujourd’hui est lundi et demain sera mardi.", "etat": "attente", "source": "Jean, 2027-01-01"}, {"id": "j6", "titre": "LES POMMES DU PANIER", "c": 2, "n": 0, "q": "Dans un panier, il y a 5 pommes. Tu prends 2 pommes. Combien de pommes possèdes-tu maintenant ?", "o": ["2", "3", "5", "7"], "bonne": 0, "explication": "Tu as pris deux pommes, donc tu en possèdes deux.", "etat": "attente", "source": "Jean, 2027-01-01"}, {"id": "j7", "titre": "LE PORTRAIT MYSTÉRIEUX", "c": 6, "n": 2, "q": "Un homme regarde une photographie et dit :\n\nJe n’ai ni frère ni sœur, mais le père de cet homme est le fils de mon père.\n\nQui est sur la photographie ?", "o": ["Son père", "Son fils", "Son grand-père", "Son oncle"], "bonne": 1, "explication": "Le fils de son père, c’est lui-même. Il est donc le père de la personne photographiée.", "etat": "attente", "source": "Jean, 2027-01-01"}, {"id": "j8", "titre": "LES INTERRUPTEURS", "c": 6, "n": 2, "q": "Trois interrupteurs se trouvent à l’extérieur d’une pièce fermée. Une ampoule à l’intérieur est commandée par un seul interrupteur.\n\nTu peux manipuler les interrupteurs, mais tu ne peux entrer qu’une seule fois.\n\nComment trouver le bon interrupteur ?", "o": ["Allumer les trois.", "Allumer le premier pendant quelques minutes, l’éteindre, puis allumer le deuxième avant d’entrer.", "Allumer les trois successivement.", "C’est impossible."], "bonne": 1, "explication": "Si l’ampoule est allumée, c’est le deuxième. Si elle est éteinte mais chaude, c’est le premier. Si elle est froide, c’est le troisième. Cette énigme suppose une ampoule qui chauffe.", "etat": "attente", "source": "Jean, 2027-01-01"}, {"id": "j9", "titre": "LA SUITE MYSTÉRIEUSE", "c": 1, "n": 1, "q": "Observe : 2 – 6 – 12 – 20 – 30 – ?\n\nQuel est le prochain nombre ?", "o": ["36", "40", "42", "44"], "bonne": 2, "explication": "On ajoute successivement 4, 6, 8, 10 et 12.", "etat": "attente", "source": "Jean, 2027-01-01"}, {"id": "j10", "titre": "LES MACHINES", "c": 1, "n": 1, "q": "Si 5 machines fabriquent 5 objets en 5 minutes, combien de temps faudra-t-il à 100 machines identiques pour fabriquer 100 objets ?", "o": ["5 minutes", "20 minutes", "100 minutes", "500 minutes"], "bonne": 0, "explication": "Chaque machine fabrique un objet en 5 minutes. Elles travaillent simultanément.", "etat": "attente", "source": "Jean, 2027-01-01"}, {"id": "j11", "titre": "LES FRÈRES ET LES SŒURS", "c": 1, "n": 1, "q": "Dans une famille, il y a 3 garçons. Chaque garçon a exactement 2 sœurs. Combien y a-t-il d’enfants ?", "o": ["5", "6", "8", "9"], "bonne": 0, "explication": "Les trois garçons ont les mêmes deux sœurs. Total : 5 enfants.", "etat": "attente", "source": "Jean, 2027-01-01"}, {"id": "j12", "titre": "LES TROIS PANIERS", "c": 1, "n": 2, "q": "Tu as trois paniers : un contient uniquement des pommes, un uniquement des oranges et un contient les deux fruits.\n\nToutes les étiquettes sont incorrectes. Tu peux tirer un seul fruit d’un seul panier sans regarder.\n\nDans quel panier dois-tu prendre le fruit ?", "o": ["Celui étiqueté Pommes.", "Celui étiqueté Oranges.", "Celui étiqueté Mélange.", "N’importe lequel."], "bonne": 2, "explication": "Le panier étiqueté Mélange ne contient pas de mélange. Le fruit tiré permet d’identifier son contenu et de déduire celui des autres paniers.", "etat": "attente", "source": "Jean, 2027-01-01"}, {"id": "j13", "titre": "LA POIGNÉE DE MAIN", "c": 8, "n": 1, "q": "Cinq personnes se rencontrent. Chacune serre la main de toutes les autres une seule fois.\n\nCombien de poignées de main sont échangées ?", "o": ["5", "10", "15", "20"], "bonne": 1, "explication": "Il existe 10 paires différentes de personnes.", "etat": "attente", "source": "Jean, 2027-01-01"}, {"id": "j14", "titre": "LA BOULE PLUS LOURDE", "c": 1, "n": 2, "q": "Tu possèdes 8 boules identiques en apparence. Une seule est plus lourde.\n\nTu disposes d’une balance à deux plateaux et de deux pesées maximum.\n\nComment trouver la boule ?", "o": ["Peser les 8 ensemble.", "Peser 4 contre 4.", "Peser 3 contre 3, puis utiliser la deuxième pesée pour identifier la boule parmi les boules suspectes.", "C’est impossible."], "bonne": 2, "explication": "Si un côté est plus lourd, la boule est parmi les trois de ce côté. Sinon, elle est parmi les deux restantes. La deuxième pesée permet de trouver la boule.", "etat": "attente", "source": "Jean, 2027-01-01"}, {"id": "j15", "titre": "LE LOUP, LA CHÈVRE ET LE CHOU", "c": 6, "n": 2, "q": "Un fermier doit traverser une rivière avec un loup, une chèvre et un chou.\n\nSon bateau transporte le fermier et un seul élément à la fois.\n\nIl ne peut jamais laisser le loup seul avec la chèvre ni la chèvre seule avec le chou.\n\nComment doit-il procéder ?", "o": ["Emporter le loup en premier.", "Emporter le chou en premier.", "Emporter la chèvre en premier, puis la ramener si nécessaire.", "Emporter le loup et revenir chercher la chèvre."], "bonne": 2, "explication": "Il transporte la chèvre, revient seul, transporte le loup, ramène la chèvre, transporte le chou, revient seul, puis transporte la chèvre.", "etat": "attente", "source": "Jean, 2027-01-01"}, {"id": "j16", "titre": "LES QUATRE CHATS", "c": 2, "n": 0, "q": "Dans une pièce carrée, il y a un chat dans chacun des quatre coins.\n\nChaque chat voit les trois autres.\n\nCombien y a-t-il de chats ?", "o": ["3", "4", "8", "12"], "bonne": 1, "explication": "Il y a un chat dans chacun des quatre coins.", "etat": "attente", "source": "Jean, 2027-01-01"}, {"id": "j17", "titre": "L’ESCARGOT", "c": 1, "n": 1, "q": "Un escargot doit grimper un mur de 10 mètres.\n\nChaque jour, il monte de 3 mètres, mais chaque nuit, il redescend de 2 mètres.\n\nEn combien de jours atteint-il le sommet ?", "o": ["7 jours", "8 jours", "9 jours", "10 jours"], "bonne": 1, "explication": "Après sept nuits, il est à 7 mètres. Le huitième jour, il atteint le sommet et ne redescend plus.", "etat": "attente", "source": "Jean, 2027-01-01"}, {"id": "j18", "titre": "LES BOUGIES", "c": 2, "n": 0, "q": "Tu allumes 5 bougies. Après un certain temps, tu en éteins 2. Les 3 autres continuent de brûler jusqu’à être entièrement consumées.\n\nCombien de bougies restera-t-il le lendemain ?", "o": ["0", "2", "3", "5"], "bonne": 1, "explication": "Les deux bougies éteintes restent intactes.", "etat": "attente", "source": "Jean, 2027-01-01"}, {"id": "j19", "titre": "LES MOUTONS", "c": 2, "n": 0, "q": "Un fermier possède 17 moutons. Tous sauf 9 s’enfuient.\n\nCombien de moutons lui reste-t-il ?", "o": ["8", "9", "17", "0"], "bonne": 1, "explication": "Tous sauf 9 signifie que 9 moutons sont restés.", "etat": "attente", "source": "Jean, 2027-01-01"}, {"id": "j20", "titre": "LE TRAIN ÉLECTRIQUE", "c": 2, "n": 0, "q": "Un train électrique roule vers le nord. Le vent souffle vers le sud.\n\nDans quelle direction part la fumée du train ?", "o": ["Vers le nord.", "Vers le sud.", "Vers l’est.", "Il ne produit pas de fumée."], "bonne": 3, "explication": "Un train électrique ne produit pas de fumée.", "etat": "attente", "source": "Jean, 2027-01-01"}];
const FICHIER_DEVINETTES = path.join(process.env.ARENA_DATA_DIR || path.join(__dirname, "data"), "devinettes.json");
function validerDevinette(x) {
  if (!x || typeof x !== "object") return null;
  const q = String(x.q || "").trim().slice(0, 2000);
  const o = (Array.isArray(x.o) ? x.o : []).map(s => String(s || "").trim().slice(0, 500));
  const bonne = parseInt(x.bonne);
  if (!x.id || !q || o.length !== 4 || o.some(s => !s) ||
      new Set(o.map(s => s.toLowerCase())).size !== 4 ||
      !(bonne >= 0 && bonne <= 3)) return null;
  return { id: String(x.id).slice(0, 60),
    titre: String(x.titre || "").trim().slice(0, 120),
    c: Math.min(10, Math.max(0, parseInt(x.c) || 0)),
    n: Math.min(2, Math.max(0, parseInt(x.n) || 0)),
    q, o, bonne,
    explication: String(x.explication || "").trim().slice(0, 2000),
    etat: ["attente", "approuvee", "refusee"].includes(x.etat) ? x.etat : "attente",
    source: String(x.source || "").slice(0, 80) };
}
// Doublons perdants du nettoyage du 2027-01-01 (voir commentaire de
// la banque) : b7 (ordre, gardée j4), b9 (frères/sœurs partagés,
// gardée j11), b10 (avant-hier, gardée j5), b11 (taux en parallèle,
// gardée j10), b15 (course 2e, gardée j1), b17 (17 moutons, gardée
// j19), b34 (vent, gardée b42), b44 (lettre de l'alphabet, gardée
// b46), f3 (cousine, gardée f10), f4 (neveu, gardée f12), f14
// (portrait, gardée j7), f18 (moi-même/belle-mère, gardée f17).
const DEVINETTES_NETTOYAGE_DOUBLONS = "2027-01-01-doublons-v1";
const DEVINETTES_DOUBLONS_REFUSES = ["b7", "b9", "b10", "b11", "b15",
  "b17", "b34", "b44", "f3", "f4", "f14", "f18"];
let nettoyageDoublonsDevinettesFait = false;
// Fusion graine + état stocké : les modifications et états stockés
// gagnent, les questions de la graine absentes du stockage (ex. les 20
// nouvelles après un déploiement) sont ajoutées, rien n'est supprimé.
// Exception unique : tant que le marqueur de nettoyage des doublons
// n'est pas dans l'état stocké, les 12 perdantes sont passées à
// « refusee » (décision de Jean) ; une fois le marqueur sauvegardé,
// plus jamais de réapplication, ses décisions ultérieures gagnent.
function fusionnerBanque(stockee, nettoyageDejaFait) {
  const parId = new Map();
  for (const x of DEVINETTES_GRAINE) parId.set(x.id, { ...x, o: [...x.o] });
  let ajoutees = 0;
  if (Array.isArray(stockee)) for (const brut of stockee) {
    const x = validerDevinette(brut);
    if (x) parId.set(x.id, x);
  }
  for (const x of DEVINETTES_GRAINE) if (!parId.has(x.id)) ajoutees++;
  if (!nettoyageDejaFait) for (const id of DEVINETTES_DOUBLONS_REFUSES) {
    const x = parId.get(id);
    if (x) x.etat = "refusee";
  }
  return { questions: [...parId.values()], ajoutees };
}
let banqueDevinettes = fusionnerBanque(null, true).questions;
try {
  const stockee = JSON.parse(fs.readFileSync(FICHIER_DEVINETTES, "utf8"));
  banqueDevinettes = fusionnerBanque(stockee && stockee.questions,
    !!(stockee && stockee.nettoyageDoublons === DEVINETTES_NETTOYAGE_DOUBLONS)).questions;
  nettoyageDoublonsDevinettesFait = true;
} catch (e) { nettoyageDoublonsDevinettesFait = true; }
function sauvegarderDevinettes() {
  let fichierOk = false;
  for (let essai = 0; essai < 3 && !fichierOk; essai++) {
    try {
      fs.mkdirSync(path.dirname(FICHIER_DEVINETTES), { recursive: true });
      const tmp = FICHIER_DEVINETTES + ".tmp";
      fs.writeFileSync(tmp, JSON.stringify({ questions: banqueDevinettes,
        nettoyageDoublons: DEVINETTES_NETTOYAGE_DOUBLONS }));
      fs.renameSync(tmp, FICHIER_DEVINETTES);
      fichierOk = true;
    } catch (e) { console.error("Sauvegarde des devinettes impossible :", e.message); }
  }
  ecrireDurable("devinettes", { questions: banqueDevinettes,
    nettoyageDoublons: DEVINETTES_NETTOYAGE_DOUBLONS });
  return fichierOk || stockageDurable;
}
const devinettesApprouvees = () => banqueDevinettes.filter(x => x.etat === "approuvee");

// --- Le Code du cadenas (nouveau jeu de Jean, 2027-01-01, d'après sa
// photo « Quel est le code du cadenas ? ») : code secret à chiffres
// tous différents, essais-indices (bien placés / mal placés / aucun),
// le public déduit. Banque de 30 puzzles (10 par niveau) à solution
// UNIQUE vérifiée par programme exhaustive (toutes les combinaisons de
// chiffres différents) ; le puzzle de la photo de Jean (490) est le
// premier, identifié. L'administrateur peut lire la banque et
// désactiver un puzzle ; désactivations persistées (Neon/fichier).
const CADENAS_BANQUE = [{"id": "cadenas-jean", "niveau": 0, "source": "Photo de Jean, 2027-01-01", "sol": "490", "clues": [["580", 1, 0], ["245", 0, 1], ["629", 0, 1], ["691", 1, 0], ["235", 0, 0]], "explication": "235 : aucun bon, donc ni 2, ni 3, ni 5. Dans 245, le seul bon chiffre est donc le 4, mal placé : le 4 n'est pas en 2e position. Dans 629, le seul bon est le 9, mal placé : le 9 n'est pas en 3e. Dans 691, un chiffre est bien placé : ce ne peut pas être le 6 (sinon 629 aurait aussi un bien placé), donc c'est le 9 en 2e position. Dans 580, un chiffre est bien placé : ni le 5 (éliminé), ni le 8 en 2e (c'est le 9), donc le 0 est en 3e. Il reste le 4 pour la 1re position : le code est 490."}, {"id": "cadenas-f1", "niveau": 0, "sol": "517", "clues": [["213", 1, 0], ["128", 0, 1], ["607", 1, 0], ["548", 1, 0], ["246", 0, 0]], "explication": "Par élimination : 213 (un chiffre est correct et bien placé) ne laisse que 126 codes possibles ; 607 (un chiffre est correct et bien placé) ne laisse que 24 codes possibles ; 548 (un chiffre est correct et bien placé) ne laisse que 6 codes possibles ; 128 (un chiffre est correct mais mal placé) ne laisse que 2 codes possibles ; 246 (aucun chiffre n'est correct) ne laisse que 1 code possible. Le seul code restant est 517."}, {"id": "cadenas-f2", "niveau": 0, "sol": "679", "clues": [["127", 0, 1], ["073", 1, 0], ["910", 0, 1], ["094", 0, 1], ["285", 0, 0]], "explication": "Par élimination : 073 (un chiffre est correct et bien placé) ne laisse que 126 codes possibles ; 094 (un chiffre est correct mais mal placé) ne laisse que 30 codes possibles ; 910 (un chiffre est correct mais mal placé) ne laisse que 6 codes possibles ; 127 (un chiffre est correct mais mal placé) ne laisse que 3 codes possibles ; 285 (aucun chiffre n'est correct) ne laisse que 1 code possible. Le seul code restant est 679."}, {"id": "cadenas-f3", "niveau": 0, "sol": "075", "clues": [["019", 1, 0], ["457", 0, 2], ["579", 1, 1], ["542", 0, 1], ["632", 0, 0]], "explication": "Par élimination : 579 (un chiffre est correct et bien placé ; un chiffre est correct mais mal placé) ne laisse que 42 codes possibles ; 457 (2 chiffres sont corrects mais mal placés) ne laisse que 9 codes possibles ; 019 (un chiffre est correct et bien placé) ne laisse que 2 codes possibles ; 542 (un chiffre est correct mais mal placé) ne laisse que 1 code possible. Le seul code restant est 075."}, {"id": "cadenas-f4", "niveau": 0, "sol": "319", "clues": [["579", 1, 0], ["642", 0, 0], ["781", 0, 1], ["365", 1, 0], ["896", 0, 1]], "explication": "Par élimination : 579 (un chiffre est correct et bien placé) ne laisse que 126 codes possibles ; 365 (un chiffre est correct et bien placé) ne laisse que 15 codes possibles ; 896 (un chiffre est correct mais mal placé) ne laisse que 5 codes possibles ; 781 (un chiffre est correct mais mal placé) ne laisse que 1 code possible. Le seul code restant est 319."}, {"id": "cadenas-f5", "niveau": 0, "sol": "360", "clues": [["091", 0, 1], ["349", 1, 0], ["258", 0, 0], ["546", 0, 1], ["134", 0, 1]], "explication": "Par élimination : 349 (un chiffre est correct et bien placé) ne laisse que 126 codes possibles ; 546 (un chiffre est correct mais mal placé) ne laisse que 30 codes possibles ; 258 (aucun chiffre n'est correct) ne laisse que 9 codes possibles ; 091 (un chiffre est correct mais mal placé) ne laisse que 3 codes possibles ; 134 (un chiffre est correct mais mal placé) ne laisse que 1 code possible. Le seul code restant est 360."}, {"id": "cadenas-f6", "niveau": 0, "sol": "461", "clues": [["170", 0, 1], ["269", 1, 0], ["237", 0, 0], ["326", 0, 1], ["094", 0, 1]], "explication": "Par élimination : 269 (un chiffre est correct et bien placé) ne laisse que 126 codes possibles ; 237 (aucun chiffre n'est correct) ne laisse que 40 codes possibles ; 094 (un chiffre est correct mais mal placé) ne laisse que 12 codes possibles ; 170 (un chiffre est correct mais mal placé) ne laisse que 3 codes possibles ; 326 (un chiffre est correct mais mal placé) ne laisse que 1 code possible. Le seul code restant est 461."}, {"id": "cadenas-f7", "niveau": 0, "sol": "379", "clues": [["859", 1, 0], ["807", 0, 1], ["150", 0, 0], ["892", 0, 1], ["538", 0, 1]], "explication": "Par élimination : 859 (un chiffre est correct et bien placé) ne laisse que 126 codes possibles ; 807 (un chiffre est correct mais mal placé) ne laisse que 30 codes possibles ; 150 (aucun chiffre n'est correct) ne laisse que 8 codes possibles ; 538 (un chiffre est correct mais mal placé) ne laisse que 1 code possible. Le seul code restant est 379."}, {"id": "cadenas-f8", "niveau": 0, "sol": "145", "clues": [["589", 0, 1], ["941", 1, 1], ["489", 0, 1], ["937", 0, 0], ["934", 0, 1]], "explication": "Par élimination : 941 (un chiffre est correct et bien placé ; un chiffre est correct mais mal placé) ne laisse que 42 codes possibles ; 937 (aucun chiffre n'est correct) ne laisse que 10 codes possibles ; 589 (un chiffre est correct mais mal placé) ne laisse que 3 codes possibles ; 489 (un chiffre est correct mais mal placé) ne laisse que 1 code possible. Le seul code restant est 145."}, {"id": "cadenas-f9", "niveau": 0, "sol": "897", "clues": [["970", 0, 2], ["137", 1, 0], ["741", 0, 1], ["506", 0, 0], ["294", 1, 0]], "explication": "Par élimination : 970 (2 chiffres sont corrects mais mal placés) ne laisse que 63 codes possibles ; 506 (aucun chiffre n'est correct) ne laisse que 15 codes possibles ; 137 (un chiffre est correct et bien placé) ne laisse que 3 codes possibles ; 294 (un chiffre est correct et bien placé) ne laisse que 1 code possible. Le seul code restant est 897."}, {"id": "cadenas-i1", "niveau": 1, "sol": "541", "clues": [["743", 1, 0], ["652", 0, 1], ["463", 0, 1], ["579", 1, 0], ["710", 0, 1]], "explication": "Par élimination : 743 (un chiffre est correct et bien placé) ne laisse que 126 codes possibles ; 579 (un chiffre est correct et bien placé) ne laisse que 15 codes possibles ; 710 (un chiffre est correct mais mal placé) ne laisse que 4 codes possibles ; 652 (un chiffre est correct mais mal placé) ne laisse que 2 codes possibles ; 463 (un chiffre est correct mais mal placé) ne laisse que 1 code possible. Le seul code restant est 541."}, {"id": "cadenas-i2", "niveau": 1, "sol": "157", "clues": [["586", 0, 1], ["807", 1, 0], ["531", 0, 2], ["073", 0, 1], ["520", 0, 1]], "explication": "Par élimination : 531 (2 chiffres sont corrects mais mal placés) ne laisse que 63 codes possibles ; 807 (un chiffre est correct et bien placé) ne laisse que 9 codes possibles ; 073 (un chiffre est correct mais mal placé) ne laisse que 2 codes possibles ; 520 (un chiffre est correct mais mal placé) ne laisse que 1 code possible. Le seul code restant est 157."}, {"id": "cadenas-i3", "niveau": 1, "sol": "450", "clues": [["156", 1, 0], ["954", 1, 1], ["541", 0, 2], ["023", 0, 1], ["275", 0, 1]], "explication": "Par élimination : 954 (un chiffre est correct et bien placé ; un chiffre est correct mais mal placé) ne laisse que 42 codes possibles ; 541 (2 chiffres sont corrects mais mal placés) ne laisse que 9 codes possibles ; 023 (un chiffre est correct mais mal placé) ne laisse que 2 codes possibles ; 275 (un chiffre est correct mais mal placé) ne laisse que 1 code possible. Le seul code restant est 450."}, {"id": "cadenas-i4", "niveau": 1, "sol": "496", "clues": [["742", 0, 1], ["650", 0, 1], ["409", 1, 1], ["354", 0, 1], ["632", 0, 1]], "explication": "Par élimination : 409 (un chiffre est correct et bien placé ; un chiffre est correct mais mal placé) ne laisse que 42 codes possibles ; 632 (un chiffre est correct mais mal placé) ne laisse que 12 codes possibles ; 742 (un chiffre est correct mais mal placé) ne laisse que 5 codes possibles ; 354 (un chiffre est correct mais mal placé) ne laisse que 2 codes possibles ; 650 (un chiffre est correct mais mal placé) ne laisse que 1 code possible. Le seul code restant est 496."}, {"id": "cadenas-i5", "niveau": 1, "sol": "032", "clues": [["265", 0, 1], ["423", 0, 2], ["438", 1, 0], ["357", 0, 1], ["607", 0, 1]], "explication": "Par élimination : 423 (2 chiffres sont corrects mais mal placés) ne laisse que 63 codes possibles ; 438 (un chiffre est correct et bien placé) ne laisse que 12 codes possibles ; 265 (un chiffre est correct mais mal placé) ne laisse que 4 codes possibles ; 607 (un chiffre est correct mais mal placé) ne laisse que 2 codes possibles ; 357 (un chiffre est correct mais mal placé) ne laisse que 1 code possible. Le seul code restant est 032."}, {"id": "cadenas-i6", "niveau": 1, "sol": "430", "clues": [["352", 0, 1], ["468", 1, 0], ["609", 0, 1], ["632", 1, 0], ["541", 0, 1]], "explication": "Par élimination : 468 (un chiffre est correct et bien placé) ne laisse que 126 codes possibles ; 632 (un chiffre est correct et bien placé) ne laisse que 15 codes possibles ; 609 (un chiffre est correct mais mal placé) ne laisse que 4 codes possibles ; 541 (un chiffre est correct mais mal placé) ne laisse que 2 codes possibles ; 352 (un chiffre est correct mais mal placé) ne laisse que 1 code possible. Le seul code restant est 430."}, {"id": "cadenas-i7", "niveau": 1, "sol": "502", "clues": [["930", 0, 1], ["310", 0, 1], ["785", 0, 1], ["518", 1, 0], ["207", 1, 1]], "explication": "Par élimination : 207 (un chiffre est correct et bien placé ; un chiffre est correct mais mal placé) ne laisse que 42 codes possibles ; 518 (un chiffre est correct et bien placé) ne laisse que 6 codes possibles ; 310 (un chiffre est correct mais mal placé) ne laisse que 2 codes possibles ; 785 (un chiffre est correct mais mal placé) ne laisse que 1 code possible. Le seul code restant est 502."}, {"id": "cadenas-i8", "niveau": 1, "sol": "901", "clues": [["804", 1, 0], ["496", 0, 1], ["531", 1, 0], ["309", 1, 1], ["204", 1, 0]], "explication": "Par élimination : 309 (un chiffre est correct et bien placé ; un chiffre est correct mais mal placé) ne laisse que 42 codes possibles ; 531 (un chiffre est correct et bien placé) ne laisse que 6 codes possibles ; 804 (un chiffre est correct et bien placé) ne laisse que 2 codes possibles ; 204 (un chiffre est correct et bien placé) ne laisse que 1 code possible. Le seul code restant est 901."}, {"id": "cadenas-i9", "niveau": 1, "sol": "041", "clues": [["208", 0, 1], ["971", 1, 0], ["429", 0, 1], ["642", 1, 0], ["845", 1, 0]], "explication": "Par élimination : 971 (un chiffre est correct et bien placé) ne laisse que 126 codes possibles ; 642 (un chiffre est correct et bien placé) ne laisse que 24 codes possibles ; 845 (un chiffre est correct et bien placé) ne laisse que 6 codes possibles ; 208 (un chiffre est correct mais mal placé) ne laisse que 2 codes possibles ; 429 (un chiffre est correct mais mal placé) ne laisse que 1 code possible. Le seul code restant est 041."}, {"id": "cadenas-i10", "niveau": 1, "sol": "735", "clues": [["386", 0, 1], ["915", 1, 0], ["978", 0, 1], ["843", 0, 1], ["467", 0, 1]], "explication": "Par élimination : 915 (un chiffre est correct et bien placé) ne laisse que 126 codes possibles ; 978 (un chiffre est correct mais mal placé) ne laisse que 30 codes possibles ; 843 (un chiffre est correct mais mal placé) ne laisse que 7 codes possibles ; 386 (un chiffre est correct mais mal placé) ne laisse que 1 code possible. Le seul code restant est 735."}, {"id": "cadenas-e1", "niveau": 2, "sol": "3219", "clues": [["7625", 0, 1], ["6275", 1, 0], ["4730", 0, 1], ["9024", 0, 2], ["5890", 0, 1], ["7528", 0, 1]], "explication": "Par élimination : 6275 (un chiffre est correct et bien placé) ne laisse que 480 codes possibles ; 4730 (un chiffre est correct mais mal placé) ne laisse que 126 codes possibles ; 5890 (un chiffre est correct mais mal placé) ne laisse que 26 codes possibles ; 9024 (2 chiffres sont corrects mais mal placés) ne laisse que 6 codes possibles ; 7528 (un chiffre est correct mais mal placé) ne laisse que 1 code possible. Le seul code restant est 3219."}, {"id": "cadenas-e2", "niveau": 2, "sol": "4821", "clues": [["8643", 0, 2], ["8059", 0, 1], ["8234", 0, 3], ["9802", 1, 1], ["8729", 1, 1], ["7039", 0, 0]], "explication": "Par élimination : 8234 (3 chiffres sont corrects mais mal placés) ne laisse que 264 codes possibles ; 7039 (aucun chiffre n'est correct) ne laisse que 33 codes possibles ; 8729 (un chiffre est correct et bien placé ; un chiffre est correct mais mal placé) ne laisse que 9 codes possibles ; 9802 (un chiffre est correct et bien placé ; un chiffre est correct mais mal placé) ne laisse que 3 codes possibles ; 8643 (2 chiffres sont corrects mais mal placés) ne laisse que 2 codes possibles ; 8059 (un chiffre est correct mais mal placé) ne laisse que 1 code possible. Le seul code restant est 4821."}, {"id": "cadenas-e3", "niveau": 2, "sol": "4751", "clues": [["7058", 1, 1], ["2503", 0, 1], ["7029", 0, 1], ["1289", 0, 1], ["6387", 0, 1], ["3024", 0, 1]], "explication": "Par élimination : 7058 (un chiffre est correct et bien placé ; un chiffre est correct mais mal placé) ne laisse que 720 codes possibles ; 7029 (un chiffre est correct mais mal placé) ne laisse que 144 codes possibles ; 1289 (un chiffre est correct mais mal placé) ne laisse que 39 codes possibles ; 6387 (un chiffre est correct mais mal placé) ne laisse que 5 codes possibles ; 2503 (un chiffre est correct mais mal placé) ne laisse que 1 code possible. Le seul code restant est 4751."}, {"id": "cadenas-e4", "niveau": 2, "sol": "7491", "clues": [["1620", 0, 1], ["1708", 0, 2], ["0724", 0, 2], ["4067", 0, 2], ["0981", 1, 1], ["7986", 1, 1]], "explication": "Par élimination : 0981 (un chiffre est correct et bien placé ; un chiffre est correct mais mal placé) ne laisse que 720 codes possibles ; 0724 (2 chiffres sont corrects mais mal placés) ne laisse que 132 codes possibles ; 1620 (un chiffre est correct mais mal placé) ne laisse que 28 codes possibles ; 4067 (2 chiffres sont corrects mais mal placés) ne laisse que 6 codes possibles ; 1708 (2 chiffres sont corrects mais mal placés) ne laisse que 2 codes possibles ; 7986 (un chiffre est correct et bien placé ; un chiffre est correct mais mal placé) ne laisse que 1 code possible. Le seul code restant est 7491."}, {"id": "cadenas-e5", "niveau": 2, "sol": "5948", "clues": [["1309", 0, 1], ["1259", 0, 2], ["0981", 1, 1], ["2901", 1, 0], ["1438", 1, 1], ["2987", 1, 1]], "explication": "Par élimination : 2901 (un chiffre est correct et bien placé) ne laisse que 480 codes possibles ; 1438 (un chiffre est correct et bien placé ; un chiffre est correct mais mal placé) ne laisse que 66 codes possibles ; 0981 (un chiffre est correct et bien placé ; un chiffre est correct mais mal placé) ne laisse que 12 codes possibles ; 1259 (2 chiffres sont corrects mais mal placés) ne laisse que 2 codes possibles ; 1309 (un chiffre est correct mais mal placé) ne laisse que 1 code possible. Le seul code restant est 5948."}, {"id": "cadenas-e6", "niveau": 2, "sol": "3501", "clues": [["4895", 0, 1], ["2518", 1, 1], ["1649", 0, 1], ["2643", 0, 1], ["3975", 1, 1], ["6078", 0, 1]], "explication": "Par élimination : 2518 (un chiffre est correct et bien placé ; un chiffre est correct mais mal placé) ne laisse que 720 codes possibles ; 3975 (un chiffre est correct et bien placé ; un chiffre est correct mais mal placé) ne laisse que 90 codes possibles ; 4895 (un chiffre est correct mais mal placé) ne laisse que 18 codes possibles ; 1649 (un chiffre est correct mais mal placé) ne laisse que 5 codes possibles ; 2643 (un chiffre est correct mais mal placé) ne laisse que 1 code possible. Le seul code restant est 3501."}, {"id": "cadenas-e7", "niveau": 2, "sol": "4571", "clues": [["5428", 0, 2], ["8293", 0, 0], ["2703", 0, 1], ["4013", 1, 1], ["7283", 0, 1], ["5183", 0, 2]], "explication": "Par élimination : 8293 (aucun chiffre n'est correct) ne laisse que 360 codes possibles ; 4013 (un chiffre est correct et bien placé ; un chiffre est correct mais mal placé) ne laisse que 72 codes possibles ; 5183 (2 chiffres sont corrects mais mal placés) ne laisse que 20 codes possibles ; 5428 (2 chiffres sont corrects mais mal placés) ne laisse que 6 codes possibles ; 2703 (un chiffre est correct mais mal placé) ne laisse que 2 codes possibles ; 7283 (un chiffre est correct mais mal placé) ne laisse que 1 code possible. Le seul code restant est 4571."}, {"id": "cadenas-e8", "niveau": 2, "sol": "1823", "clues": [["0937", 0, 1], ["1395", 1, 1], ["8514", 0, 2], ["4296", 0, 1], ["5427", 1, 0], ["3018", 0, 3]], "explication": "Par élimination : 3018 (3 chiffres sont corrects mais mal placés) ne laisse que 264 codes possibles ; 5427 (un chiffre est correct et bien placé) ne laisse que 44 codes possibles ; 1395 (un chiffre est correct et bien placé ; un chiffre est correct mais mal placé) ne laisse que 8 codes possibles ; 0937 (un chiffre est correct mais mal placé) ne laisse que 3 codes possibles ; 8514 (2 chiffres sont corrects mais mal placés) ne laisse que 1 code possible. Le seul code restant est 1823."}, {"id": "cadenas-e9", "niveau": 2, "sol": "2381", "clues": [["0187", 1, 1], ["1450", 0, 1], ["3578", 0, 2], ["5826", 0, 2], ["8923", 0, 3], ["5408", 0, 1]], "explication": "Par élimination : 8923 (3 chiffres sont corrects mais mal placés) ne laisse que 264 codes possibles ; 0187 (un chiffre est correct et bien placé ; un chiffre est correct mais mal placé) ne laisse que 36 codes possibles ; 3578 (2 chiffres sont corrects mais mal placés) ne laisse que 12 codes possibles ; 1450 (un chiffre est correct mais mal placé) ne laisse que 4 codes possibles ; 5826 (2 chiffres sont corrects mais mal placés) ne laisse que 1 code possible. Le seul code restant est 2381."}, {"id": "cadenas-e10", "niveau": 2, "sol": "0278", "clues": [["9621", 0, 1], ["2384", 0, 2], ["5174", 1, 0], ["4385", 0, 1], ["8439", 0, 1], ["4860", 0, 2]], "explication": "Par élimination : 5174 (un chiffre est correct et bien placé) ne laisse que 480 codes possibles ; 2384 (2 chiffres sont corrects mais mal placés) ne laisse que 99 codes possibles ; 4860 (2 chiffres sont corrects mais mal placés) ne laisse que 23 codes possibles ; 9621 (un chiffre est correct mais mal placé) ne laisse que 6 codes possibles ; 4385 (un chiffre est correct mais mal placé) ne laisse que 2 codes possibles ; 8439 (un chiffre est correct mais mal placé) ne laisse que 1 code possible. Le seul code restant est 0278."}];
const FICHIER_CADENAS = path.join(process.env.ARENA_DATA_DIR || path.join(__dirname, "data"), "cadenas.json");
let cadenasDesactives = new Set();
try {
  const stocke = JSON.parse(fs.readFileSync(FICHIER_CADENAS, "utf8"));
  if (stocke && Array.isArray(stocke.desactives))
    cadenasDesactives = new Set(stocke.desactives.filter(id =>
      CADENAS_BANQUE.some(x => x.id === id)));
} catch (e) {}
function sauvegarderCadenas() {
  let fichierOk = false;
  for (let essai = 0; essai < 3 && !fichierOk; essai++) {
    try {
      fs.mkdirSync(path.dirname(FICHIER_CADENAS), { recursive: true });
      const tmp = FICHIER_CADENAS + ".tmp";
      fs.writeFileSync(tmp, JSON.stringify({ desactives: [...cadenasDesactives] }));
      fs.renameSync(tmp, FICHIER_CADENAS);
      fichierOk = true;
    } catch (e) { console.error("Sauvegarde du cadenas impossible :", e.message); }
  }
  ecrireDurable("cadenas", { desactives: [...cadenasDesactives] });
  return fichierOk || stockageDurable;
}
const cadenasActifs = niveau => CADENAS_BANQUE.filter(x =>
  x.niveau === niveau && !cadenasDesactives.has(x.id));

// Premium avec date d'expiration : l'admin peut accorder 1 mois ou
// 1 an à la main en attendant le vrai paiement. Expiré = retour gratuit.
function premiumActif(u) {
  return !!u && u.plan === "premium" &&
    (!u.premiumJusquau || new Date(u.premiumJusquau).getTime() > Date.now());
}
function planCompte(u) {
  if (!u) return "gratuit";
  if (u.role === "administrateur") return "proprietaire";
  return premiumActif(u) ? "premium" : "gratuit";
}
function estIllimite(u) { return planCompte(u) !== "gratuit"; }
// Limite de participants d'une session, selon le plan de son animateur.
// null = illimité (premium ou propriétaire).
function limiteParticipantsSession(p) {
  const proprietaire = comptes.utilisateurs.find(u => u.id === p.proprietaire);
  if (!proprietaire || estIllimite(proprietaire)) return null;
  return limitesPlan().participantsGratuit;
}
function sauvegarderComptes() {
  let fichierOk = false;
  for (let essai = 0; essai < 3 && !fichierOk; essai++) {
    try {
      fs.mkdirSync(path.dirname(FICHIER_COMPTES), { recursive: true });
      const tmp = FICHIER_COMPTES + ".tmp";
      fs.writeFileSync(tmp, JSON.stringify(comptes));
      fs.renameSync(tmp, FICHIER_COMPTES);
      fichierOk = true;
    } catch (e) { console.error("Sauvegarde des comptes impossible :", e.message); }
  }
  ecrireDurable("comptes", comptes);
  // Succès si le fichier local ou la base durable a reçu l'état.
  return fichierOk || stockageDurable;
}
function empreinte(motDePasse, sel) {
  return crypto.scryptSync(String(motDePasse), sel, 64).toString("hex");
}
function motDePasseValide(mdp) {
  return typeof mdp === "string" && mdp.length >= 8 && /[A-Za-z]/.test(mdp) && /\d/.test(mdp);
}
function utilisateurPublic(u) {
  return u ? { id: u.id, nom: u.nom, courriel: u.courriel, pseudo: u.pseudo,
    role: u.role, plan: planCompte(u),
    premiumJusquau: premiumActif(u) ? (u.premiumJusquau || null) : null,
    prixPremium: prixPremium(),
    limites: estIllimite(u) ? null : limitesPlan(),
    courrielVerifie: !!u.courrielVerifie, creeLe: u.creeLe } : null;
}
// Connexion au compte : cookie de SESSION du navigateur (aucun Max-Age ni
// Expires), donc fermer complètement le navigateur ferme la connexion.
// Un simple rechargement garde le cookie et reste connecté. L'expiration
// serveur (12 h) n'est qu'un filet de sécurité pour une page restée ouverte.
// En plus, la page signale sa fermeture (pagehide) : si aucune page du même
// compte ne réapparaît dans le délai de grâce (rechargement, autre onglet),
// la session de connexion est invalidée côté serveur. Cela couvre les
// navigateurs de téléphone qui restaurent les cookies de session. La
// session Arena en cours, elle, n'est jamais touchée (décision de Jean :
// elle reste vivante et reprenable après reconnexion).
const fermeturesEnAttente = new Map(); // jeton -> minuteur
function jetonConnexion(req) {
  const m = String(req.headers.cookie || "").match(/(?:^|;\s*)arena_session=([0-9a-f]{64})/);
  return m ? m[1] : null;
}
function annulerFermeture(jeton) {
  const t = jeton && fermeturesEnAttente.get(jeton);
  if (t) { clearTimeout(t); fermeturesEnAttente.delete(jeton); }
}
function cookieSession(res, jeton) {
  res.setHeader("Set-Cookie", "arena_session=" + jeton +
    "; HttpOnly; SameSite=Lax; Path=/");
}
function creerSession(res, u) {
  const jeton = crypto.randomBytes(32).toString("hex");
  comptes.sessions[jeton] = { utilisateur: u.id, expire: Date.now() + 12 * 3600 * 1000 };
  sauvegarderComptes();
  cookieSession(res, jeton);
}
function utilisateurConnecte(req) {
  const jeton = jetonConnexion(req);
  if (!jeton) return null;
  const sess = comptes.sessions[jeton];
  if (!sess || sess.expire < Date.now()) return null;
  // Une page du compte est bien vivante : annule une fermeture en attente.
  annulerFermeture(jeton);
  return comptes.utilisateurs.find(u => u.id === sess.utilisateur) || null;
}
function nouveauCompte(b, role) {
  const nom = String(b.nom || "").trim().slice(0, 80);
  const courriel = String(b.courriel || "").trim().toLowerCase().slice(0, 120);
  const pseudo = String(b.pseudo || "").trim().slice(0, 30);
  if (!nom) return { erreur: "Entrez votre nom et prénom." };
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(courriel)) return { erreur: "Adresse courriel invalide." };
  if (!/^[A-Za-z0-9_.-]{3,30}$/.test(pseudo))
    return { erreur: "Nom d’utilisateur : 3 à 30 caractères (lettres, chiffres, . _ -)." };
  if (!motDePasseValide(b.motDePasse))
    return { erreur: "Mot de passe sécurisé : au moins 8 caractères, avec une lettre et un chiffre." };
  if (b.motDePasse !== b.confirmation) return { erreur: "Les deux mots de passe ne correspondent pas." };
  if (comptes.utilisateurs.some(u => u.courriel === courriel))
    return { erreur: "Un compte existe déjà avec cette adresse courriel." };
  if (comptes.utilisateurs.some(u => u.pseudo.toLowerCase() === pseudo.toLowerCase()))
    return { erreur: "Ce nom d’utilisateur est déjà pris. Choisissez-en un autre." };
  const sel = crypto.randomBytes(16).toString("hex");
  // Le plan n'est jamais lu depuis la requête : gratuit par défaut,
  // premium seulement si l'administrateur le bascule (ou propriétaire).
  const u = { id: crypto.randomUUID(), nom, courriel, pseudo, role,
    plan: role === "administrateur" ? "premium" : "gratuit",
    premiumJusquau: null,
    sel, empreinte: empreinte(b.motDePasse, sel),
    courrielVerifie: false, jetonVerification: crypto.randomBytes(24).toString("hex"),
    jetonReinitialisation: null, creeLe: new Date().toISOString() };
  comptes.utilisateurs.push(u);
  if (!sauvegarderComptes()) { comptes.utilisateurs.pop(); return { erreur: "Sauvegarde impossible, réessayez." }; }
  return { utilisateur: u };
}

// Compte propriétaire permanent via variables d’environnement (Render) :
// ARENA_PROPRIETAIRE_NOM, _COURRIEL, _PSEUDO, _MOT_DE_PASSE. Au démarrage,
// si aucun administrateur n’existe (ex. disque effacé par un redéploiement),
// le compte propriétaire est recréé automatiquement avec ces informations.
// Le mot de passe vit dans les réglages Render du propriétaire, jamais dans le code.
function amorcerProprietaire() {
  const { ARENA_PROPRIETAIRE_NOM: nom, ARENA_PROPRIETAIRE_COURRIEL: courriel,
    ARENA_PROPRIETAIRE_PSEUDO: pseudo, ARENA_PROPRIETAIRE_MOT_DE_PASSE: mdp } = process.env;
  if (!courriel || !pseudo || !mdp) return;
  if (comptes.utilisateurs.some(u => u.role === "administrateur")) return;
  const sel = crypto.randomBytes(16).toString("hex");
  comptes.utilisateurs.push({ id: crypto.randomUUID(), nom: nom || "Propriétaire",
    courriel: courriel.trim().toLowerCase(), pseudo: pseudo.trim(), role: "administrateur",
    plan: "premium",
    sel, empreinte: empreinte(mdp, sel), courrielVerifie: true,
    jetonVerification: null, jetonReinitialisation: null, creeLe: new Date().toISOString() });
  sauvegarderComptes();
  console.log("Compte propriétaire amorcé depuis les variables d’environnement.");
}
// --- Règle générale de Jean (2027-01-01), héritée du Trait impossible :
// une PARTIE compte exactement 3 manches, puis le jeu s'arrête sur les
// résultats et l'animateur démarre un autre jeu. Pour les jeux à niveaux,
// manche 1 Facile, manche 2 Intermédiaire, manche 3 Expert/Difficile.
// Mon Correspondant n'a pas de niveaux : même arrêt après 3 manches,
// sans inventer de difficulté. Tout futur jeu à niveaux ajouté à
// JEUX_3_MANCHES hérite du mécanisme. Exceptions où l'animateur décide
// de la fin : les Devinettes (nombre de questions choisi) et Les 13
// Boules (pas de durée imposée, voir plus bas).
const NIVEAUX = ["Facile", "Intermédiaire", "Expert"];
const JEUX_3_MANCHES = new Set(["Réflexe",
  "L’Espion", "L’Œil de Lynx", "Le Trait impossible", "Anneaux enchevêtrés",
  "Mon Correspondant", "Le Défi des formes", "Son Mystère",
  "Le Code du cadenas"]);
// Exception demandée par Jean (2027-01-01) : aux Devinettes, c'est
// l'animateur qui décide combien de questions il pose et quand il arrête.
// La partie compte le nombre de questions choisi (1 à 30, défaut 10),
// avec progression par tiers : premier tiers Facile, deuxième
// Intermédiaire, dernier Expert. Bouton « Terminer la partie » à tout moment.
const JEU_DEVINETTES = "Le Grand Défi des devinettes";
// Exception 13 Boules (Jean, 2027-01-01) : jeu de mémoire qui demande du
// temps, aucune durée fixe imposée. Une seule partie (une manche) qui
// continue jusqu'à la réussite complète 1->13 ou jusqu'à ce que
// l'animateur mette fin au jeu selon son public (« Terminer la partie »).
// Une erreur retourne toutes les boules face cachée et on recommence à
// zéro, même disposition : il faut se rappeler où étaient les numéros.
const JEU_BOULES = "Les 13 Boules";
const jeuAnimateurDecide = jeu => jeu === JEU_DEVINETTES || jeu === JEU_BOULES;
const COULEUR_BOULES_DEFAUT = "#d4af37"; // doré, choix de Jean
const totalManchesPartie = p => p.jeu === JEU_DEVINETTES
  ? Math.min(30, Math.max(1, parseInt(p.manches) || 10))
  : p.jeu === JEU_BOULES ? 1 : 3;
const niveauDevinettes = (rang, total) =>
  Math.min(2, Math.floor(rang * 3 / Math.max(1, total)));
const JEUX_SANS_NIVEAU = new Set(["Mon Correspondant", "Les 13 Boules"]);
const rangPartie = p => p.lancements != null ? p.lancements : (p.traitLancements || 0);
function synchroniserTrait(p) {
  if (p.jeu === "Le Trait impossible") {
    p.traitLancements = rangPartie(p);
    p.traitTerminee = !!p.partieTerminee;
  }
}
function marquerFinPartie(p) {
  capturerManche(p);
  const mc = p.mancheEnCours;
  if ((JEUX_3_MANCHES.has(p.jeu) || jeuAnimateurDecide(p.jeu)) &&
      mc && mc.close && rangPartie(p) >= totalManchesPartie(p)) {
    p.partieTerminee = true;
    if (JEUX_3_MANCHES.has(p.jeu)) p.manches = 3;
    if (p.jeu === JEU_BOULES) p.manches = 1;
    synchroniserTrait(p);
    preparerMaillon(p);
  }
}
// --- Maillon faible (demande de Jean, 2027-01-01) : jeu collectif, pour
// l'animation. Après chaque partie, on détermine le maillon faible : le
// moins de points gagnés DANS CETTE PARTIE ; à égalité, le plus de temps
// total de réponse/réalisation sur les manches (GO -> réponse/validation,
// non-réponse = temps plein de la manche). Égalité exacte (mêmes points,
// même temps au dixième) : candidats au vote en public, l'animateur
// confirme le choix final (on vote pour SAUVER : le moins sauvé reste) ; le désigné passe devant (danse, chanson ou
// défi du public). Historique conservé dans la session, durable (Neon).
function capturerManche(p) {
  const mc = p.mancheEnCours;
  if (!mc || !mc.close || mc.captureMaillon) return;
  mc.captureMaillon = true;
  const gains = {}, temps = {};
  for (const part of p.participants) {
    const r = (mc.reponses || {})[part.id];
    const res = (mc.resultats || []).find(x => x.id === part.id);
    gains[part.id] = r ? (r.gains || 0) : res ? (res.gains || 0) : 0;
    let t = r && r.ecoule != null ? r.ecoule : (mc.tempsAction || {})[part.id];
    if (t == null) t = mc.type === "boules"
      ? Math.max(0, ((mc.fermeLe || Date.now()) - mc.debut) / 1000)
      : mc.duree || 0; // pas de réponse : temps plein (13 Boules : temps réel écoulé)
    temps[part.id] = Math.round(Math.max(0, Math.min(mc.duree || t, t)) * 10) / 10;
  }
  (p.historiquePartie = p.historiquePartie || []).push({ gains, temps });
}
function preparerMaillon(p) {
  if (p.maillon) return; // déjà déterminé pour cette partie
  capturerManche(p);
  const stats = {};
  for (const h of p.historiquePartie || [])
    for (const id of Object.keys(h.gains)) {
      const st = stats[id] = stats[id] || { points: 0, temps: 0, manches: 0 };
      st.points += h.gains[id]; st.temps += h.temps[id] || 0; st.manches++;
    }
  const classement = p.participants.filter(x => stats[x.id]).map(x => ({
    id: x.id, prenom: x.prenom, points: stats[x.id].points,
    temps: Math.round(stats[x.id].temps * 10) / 10, manches: stats[x.id].manches,
  })).sort((a, b) => a.points - b.points || b.temps - a.temps);
  if (p.participants.length < 2 || classement.length < 2) {
    p.maillon = { jeu: p.jeu, etat: "aucun", candidats: [], votes: {}, designe: null,
      gage: null, classement,
      message: "🔗 Maillon faible : avec un seul participant, pas de maillon faible cette fois !" };
    return;
  }
  const minPoints = Math.min(...classement.map(x => x.points));
  const bas = classement.filter(x => x.points === minPoints);
  const maxTemps = Math.max(...bas.map(x => x.temps));
  const candidats = bas.filter(x => x.temps === maxTemps);
  p.maillon = { jeu: p.jeu, candidats, votes: {}, designe: null, gage: null,
    classement, creeLe: new Date().toISOString(),
    etat: candidats.length > 1 ? "candidats" : "designe" };
  if (candidats.length === 1) p.maillon.designe = candidats[0].id;
}
function archiverMaillon(p) {
  const m = p.maillon;
  if (!m || m.archive || m.etat === "aucun") return;
  m.archive = true;
  const designe = m.candidats.find(c => c.id === m.designe) || null;
  (p.historiqueMaillons = p.historiqueMaillons || []).push({
    jeu: m.jeu, date: new Date().toISOString(),
    candidats: m.candidats.map(c => ({ prenom: c.prenom, points: c.points, temps: c.temps })),
    designe: designe ? designe.prenom : null,
    points: designe ? designe.points : null, temps: designe ? designe.temps : null,
    gage: m.gage || null, accompli: m.etat === "accompli", passe: m.etat === "passe",
  });
}
function vueMaillon(p) {
  const m = p.maillon;
  if (!m) return null;
  const compte = {};
  for (const v of Object.values(m.votes || {})) compte[v] = (compte[v] || 0) + 1;
  return { jeu: m.jeu, etat: m.etat, message: m.message || null,
    candidats: m.candidats.map(c => ({ ...c, voix: compte[c.id] || 0 })),
    classement: m.classement || [], designe: m.designe, gage: m.gage,
    ontVote: Object.keys(m.votes || {}) };
}
const messagePartieTerminee = p => "🏁 Partie de " + p.jeu + " terminée : " +
  (p.jeu === JEU_DEVINETTES
    ? "l’animateur a arrêté la partie après " + rangPartie(p) +
      " question(s) sur les " + totalManchesPartie(p) + " choisies. "
    : p.jeu === JEU_BOULES
    ? "l’animateur a mis fin au jeu (ou toutes les boules ont été trouvées). "
    : JEUX_SANS_NIVEAU.has(p.jeu)
    ? "les 3 manches sont jouées. "
    : "les 3 manches (Facile, Intermédiaire, Expert) sont jouées. ") +
  "Le jeu est arrêté — choisissez la prochaine partie dans le menu ☰ ou avec « Changer de jeu ».";
function vuePublique(p) {
  const v = {
    code: p.code, jeu: p.jeu, niveau: p.niveau, manches: p.manches,
    etat: p.etat, manche: p.manche, creeeLe: p.creeeLe, serveurMaintenant: Date.now(),
    // Progression du Trait impossible (demande de Jean) : manche 1 Facile,
    // manche 2 Intermédiaire, manche 3 Expert, puis la partie s'arrête.
    lancements: rangPartie(p),
    traitLancements: p.traitLancements || 0,
    traitTerminee: !!p.traitTerminee,
    partieTerminee: !!(p.partieTerminee || p.traitTerminee),
    traitDerniereFigure: p.traitDerniereFigure || null,
    // Inscription des participants : ouverte à l'ouverture de la session,
    // fermée par l'animateur (« Mettre fin à l'inscription ») ou dès qu'une
    // manche est lancée. Les écrans animateur/TV n'affichent le code et le
    // QR que lorsque l'inscription est ouverte.
    inscriptionOuverte: p.inscriptionOuverte !== false &&
      !(p.mancheEnCours && !p.mancheEnCours.close) && p.etat !== "terminee",
    participants: p.participants.map(x => ({ id: x.id, prenom: x.prenom, points: x.points })),
    // Plan de l'animateur : l'écran animateur affiche « Participants :
    // X/10 (plan gratuit) » pendant l'inscription. null = illimité.
    planAnimateur: planCompte(comptes.utilisateurs.find(u => u.id === p.proprietaire)),
    limiteParticipants: limiteParticipantsSession(p),
    maillon: vueMaillon(p),
    historiqueMaillons: p.historiqueMaillons || [],
    chaises: p.chaises || [],
    chaisesLibres: (p.chaises || []).filter(c =>
      !p.participants.some(x => x.prenom.toLowerCase() === c.toLowerCase())),
  };
  if (p.mancheEnCours) {
    const mc = p.mancheEnCours;
    v.mancheEnCours = {
      type: mc.type, question: mc.question, options: mc.options || null,
      cible: mc.cible != null ? mc.cible : null, vitesse: mc.vitesse || null,
      duree: mc.duree, debut: mc.debut, departA: mc.departA || null, close: !!mc.close,
      reponsesRecues: Object.keys((mc.type === "espion" || mc.type === "correspondant") ? mc.saisies : mc.reponses).length,
      ontRepondu: Object.keys((mc.type === "espion" || mc.type === "correspondant") ? mc.saisies : mc.reponses),
    };
    if (mc.type === "lynx") {
      v.mancheEnCours.epreuve = mc.epreuve;
      v.mancheEnCours.phase = mc.phase;
      v.mancheEnCours.colonnes = mc.colonnes;
      v.mancheEnCours.grilles = mc.epreuve === 1 && mc.phase === "jeu" ? [] : mc.grilles;
      if (mc.phase === "voir") { v.mancheEnCours.vueSecondes = mc.vue; v.mancheEnCours.finVoir = mc.debut + mc.vue * 1000; }
      if (mc.epreuve === 1 && mc.phase === "jeu") {
        v.mancheEnCours.question = "👁️ L’Œil de Lynx — Mémoire : " + mc.qMemoire;
        v.mancheEnCours.options = mc.options;
      }
      if (mc.close) v.mancheEnCours.sol = mc.sol;
    }
    if (mc.type === "anneaux") {
      v.mancheEnCours.L = mc.L;
      v.mancheEnCours.niv = mc.niv;
    }
    if (mc.type === "trait") {
      v.mancheEnCours.figure = mc.figure;
      if (mc.close) v.mancheEnCours.sol = mc.sol;
    }
    if (mc.type === "formes") {
      v.mancheEnCours.figure = mc.figure;
    }
    if (mc.type === "boules") {
      v.mancheEnCours.couleur = mc.couleur;
      v.mancheEnCours.progres = Object.fromEntries(
        Object.entries(mc.etats).map(([id, e]) => [id, {
          trouves: e.trouves, meilleur: e.meilleur || 0, erreurs: e.erreurs || 0,
          fini: e.fini, reussi: e.reussi, temps: e.temps }]));
    }
    if (mc.type === "cadenas") {
      // Indices publics en grand ; la solution et l'explication ne
      // sortent qu'à la clôture, jamais avant.
      v.mancheEnCours.cadenas = { niveau: mc.niv, longueur: mc.longueur,
        indices: mc.indices };
      if (mc.close) {
        v.mancheEnCours.cadenas.solution = mc.solution;
        v.mancheEnCours.explication = mc.explication;
      }
    }
    if (mc.type === "son") {
      v.mancheEnCours.son = mc.defi;
      v.mancheEnCours.ecoute2 = mc.ecoute2;
      if (mc.close) v.mancheEnCours.revelation = mc.rep;
    }
    if (mc.type === "correspondant") {
      v.mancheEnCours.phase = mc.phase;
      v.mancheEnCours.tour = mc.tour;
      v.mancheEnCours.cible = mc.phase === "question" ? mc.cible : null;
      v.mancheEnCours.gt = mc.gt ? (p.participants.find(x => x.id === mc.gt) || {}).prenom : null;
      v.mancheEnCours.salle = p.participants.map(x => ({ id: x.id, prenom: x.prenom, traits: mc.traits[x.id] }));
      v.mancheEnCours.verrouilles = Object.keys(mc.verrous).length;
      v.mancheEnCours.parisRecus = !!mc.paris;
      if (mc.close) v.mancheEnCours.revelation = mc.revelation;
    }
    if (mc.type === "espion") {
      const nom = id => (p.participants.find(x => x.id === id) || {}).prenom || "?";
      v.mancheEnCours.phase = mc.phase;
      v.mancheEnCours.categorie = mc.categorie;
      v.mancheEnCours.indices = Object.entries(mc.indices || {}).map(([id, t]) => ({ prenom: nom(id), texte: t }));
      v.mancheEnCours.accusations = Object.entries(mc.accusations || {}).filter(([, v2]) => v2).map(([id, v2]) => ({ prenom: nom(id), soupconne: nom(v2) }));
      if (mc.close) {
        v.mancheEnCours.mot = mc.mot;
        v.mancheEnCours.espions = mc.espions.map(nom);
        v.mancheEnCours.issue = mc.issue;
      }
    }
    // La bonne réponse et les gains ne sont révélés qu'à la clôture.
    if (mc.close) {
      v.mancheEnCours.bonne = mc.bonne != null ? mc.bonne : null;
      // Correction + explication courte, seulement à la clôture de la
      // question (jamais avant la fin du temps de réponse).
      if (mc.explication) v.mancheEnCours.explication = mc.explication;
      v.mancheEnCours.resultats = Object.entries(mc.reponses).map(([id, r]) => {
        const part = p.participants.find(x => x.id === id);
        return { id, prenom: part ? part.prenom : "?", valeur: r.valeur, gains: r.gains };
      }).sort((a, b) => b.gains - a.gains);
    }
  }
  return v;
}
const ESPION_CATS = {
  Animaux: "Lion Éléphant Crocodile Girafe Dauphin Papillon Aigle Serpent",
  Alimentation: "Pizza Chocolat Banane Hamburger Fromage Glace Spaghetti",
  Objets: "Téléphone Ordinateur Montre Parapluie Miroir Télévision Chaise",
  Lieux: "École Hôpital Plage Aéroport Restaurant Cinéma Bibliothèque",
  Transports: "Avion Autobus Train Bateau Moto Vélo Hélicoptère",
  Métiers: "Médecin Enseignant Pompier Pilote Cuisinier Policier",
  Sports: "Football Basketball Tennis Natation Boxe Volleyball",
  Difficiles: "Boussole Sablier Apiculteur Phare Ombre Silence Horloger Mirage",
};
const net = x => String(x).toLowerCase().normalize("NFD").replace(/[^a-z]/g, "");
function finirEspion(p, pris, trouve) {
  const mc = p.mancheEnCours;
  mc.issue = pris
    ? (p.participants.find(x => x.id === pris) || {}).prenom + " démasqué. " + (trouve ? "Il devine le mot : l’espion gagne." : "Les agents gagnent.")
    : "L’espion n’est pas identifié : il gagne.";
  for (const part of p.participants) {
    const estEspion = mc.espions.includes(part.id);
    const gains = estEspion ? (part.id !== pris ? 150 : trouve ? 200 : 0)
      : (mc.espions.includes(mc.votes[part.id]) ? 100 : 0);
    mc.reponses[part.id] = { valeur: mc.votes[part.id] || null, gains };
  }
  mc.close = true;
  for (const [id, r] of Object.entries(mc.reponses)) {
    const part = p.participants.find(x => x.id === id);
    if (part) part.points += r.gains;
  }
}
function avancerEspion(p) {
  const mc = p.mancheEnCours;
  if (!mc || mc.type !== "espion" || mc.close) return;
  if (mc.phase === "indice") { mc.indices = { ...mc.saisies }; mc.saisies = {}; mc.phase = "libre"; }
  else if (mc.phase === "libre") { mc.accusations = { ...mc.saisies }; mc.saisies = {}; mc.phase = "vote"; }
  else if (mc.phase === "vote") {
    mc.votes = { ...mc.saisies }; mc.saisies = {};
    const compte = {};
    for (const v of Object.values(mc.votes)) if (v) compte[v] = (compte[v] || 0) + 1;
    mc.compte = compte;
    const max = Math.max(0, ...Object.values(compte));
    const tete = Object.keys(compte).filter(x => compte[x] === max);
    if (tete.length === 1 && mc.espions.includes(tete[0])) { mc.pris = tete[0]; mc.phase = "chance"; }
    else finirEspion(p, null, false);
  }
  else if (mc.phase === "chance") {
    finirEspion(p, mc.pris, net(mc.saisies[mc.pris] || "") === net(mc.mot));
  }
}
const LYNX_F = "🍎 🍌 🍇 🚗 ⚽ 📘 🎩 🐶 🐱 🌻 🔑 🎈".split(" ");
const LYNX_NIV = [{ c: 5, l: 5, d: 5, o: 9, vue: 15 }, { c: 6, l: 6, d: 5, o: 14, vue: 12 }, { c: 6, l: 7, d: 5, o: 20, vue: 10 }]; // mémorisation : au moins 10 s; Différences : exactement 5 changements, jamais plus (règles de Jean)
const LYNX_INTRUS = [[["😀","😃"],["🕐","🕑"],["🌕","🌖"]],[["😃","😄"],["🕒","🕞"],["😐","😑"]],[["😄","😁"],["🕙","🕥"],["🌗","🌘"]]];
const melange = a => a.map(x => [Math.random(), x]).sort((x, y) => x[0] - y[0]).map(x => x[1]);
function genererLynx(p, rang) {
  const niv = rang != null ? rang : ({ "Facile": 0, "Intermédiaire": 1, "Expert": 2 }[p.niveau] || 0);
  const N = LYNX_NIV[niv];
  const epreuve = (rang != null ? rang : p.manche) % 3; // 0 Différences, 1 Mémoire, 2 Intrus (rotation)
  const base = { type: "lynx", epreuve, duree: epreuve === 1 ? 120 : 180, debut: Date.now(), reponses: {}, close: false, ordre: [] };
  if (epreuve === 0) {
    const g = Array.from({ length: N.c * N.l }, () => LYNX_F[crypto.randomInt(LYNX_F.length)]);
    const h = [...g];
    const sol = melange([...g.keys()]).slice(0, N.d);
    for (const i of sol) h[i] = melange(LYNX_F.filter(x => x !== g[i]))[0];
    return { ...base, question: "👁️ L’Œil de Lynx — Différences : touchez les " + N.d + " différences sur la 2e image",
      colonnes: N.c, grilles: [g, h], sol: sol.map(String), phase: "jeu" };
  }
  if (epreuve === 1) {
    const g = Array(25).fill("▫️");
    const pos = melange([...g.keys()]).slice(0, N.o);
    if (!pos.includes(4)) pos[0] = 4;
    for (const i of pos) g[i] = LYNX_F[crypto.randomInt(6)];
    const x = g[pos[crypto.randomInt(pos.length)]];
    const q = Math.random() < .5
      ? ["Combien de " + x + " ?", g.filter(y => y === x).length]
      : ["Quel objet était en haut à droite ?", g[4]];
    const options = typeof q[1] === "number"
      ? melange([q[1], q[1] + 1, q[1] + 2, q[1] - 1 || q[1] + 3]).map(String)
      : melange([q[1], ...melange(LYNX_F.slice(0, 6).filter(y => y !== q[1])).slice(0, 3)]);
    return { ...base, question: "👁️ L’Œil de Lynx — Mémoire : mémorisez l’image !",
      colonnes: 5, grilles: [g], qMemoire: q[0], options, sol: [String(q[1])], phase: "voir", vue: N.vue };
  }
  const [a, b] = LYNX_INTRUS[niv][crypto.randomInt(3)];
  const n = N.c * N.c, i = crypto.randomInt(n);
  const g = Array(n).fill(a); g[i] = b;
  return { ...base, question: "👁️ L’Œil de Lynx — Intrus : touchez l’intrus",
    colonnes: N.c, grilles: [g], sol: [String(i)], phase: "jeu" };
}

// --- Mon Correspondant en direct ---
const CORR_PTS = [100, 80, 60, 40, 20];
const corrTraits = c => ["Je suis " + (c & 1 ? "une femme" : "un homme"),
  "Je porte du " + ["bleu", "noir", "rouge", "vert", "blanc"][(c >> 4) % 5],
  c & 2 ? "Je porte des lunettes" : "Je n’ai pas de lunettes",
  c & 4 ? "J’ai les cheveux courts" : "J’ai les cheveux longs",
  c & 8 ? "Je porte une montre" : "Je ne porte pas de montre",
  "Mes chaussures sont " + ["noires", "blanches", "brunes"][c % 3]];
function corrPaires(p, mc) {
  const autres = melange(p.participants.map(x => x.id).filter(id => id !== mc.gt));
  mc.paires = {};
  for (let k = 0; k < autres.length; k += 2) {
    mc.paires[autres[k]] = autres[k + 1];
    mc.paires[autres[k + 1]] = autres[k];
  }
  mc.phase = "indice"; mc.tour = 1; mc.saisies = {};
}
function corrClore(p, mc) {
  mc.close = true; mc.phase = "revelation";
  const nom = id => (p.participants.find(x => x.id === id) || {}).prenom || "?";
  mc.resultats = [];
  for (const part of p.participants) {
    let gains = 0;
    if (part.id === mc.gt) {
      const bons = (mc.paris || []).filter(([a, b]) => mc.paires[a] === b).length;
      gains = bons * 50;
    } else if (mc.verrous[part.id] && mc.verrous[part.id].choix === mc.paires[part.id]) {
      gains = CORR_PTS[mc.verrous[part.id].tour - 1] || 0;
    }
    part.points += gains;
    mc.resultats.push({ id: part.id, prenom: part.prenom, gains, points: part.points });
  }
  mc.revelation = Object.keys(mc.paires)
    .filter(id => id < mc.paires[id])
    .map(id => ({ a: nom(id), b: nom(mc.paires[id]),
      aJuste: !!(mc.verrous[id] && mc.verrous[id].choix === mc.paires[id]),
      bJuste: !!(mc.verrous[mc.paires[id]] && mc.verrous[mc.paires[id]].choix === id) }));
}
function corrAvancer(p, mc) {
  if (mc.phase === "question") {
    // Grand Témoin : réponse fausse la plus lente, sinon la plus lente.
    const entrees = Object.entries(mc.saisies);
    const faux = entrees.filter(([, v]) => v.couleur !== mc.cible);
    const pool = faux.length ? faux : entrees;
    mc.gt = pool.sort((a, b) => b[1].temps - a[1].temps)[0][0];
    corrPaires(p, mc);
  } else if (mc.phase === "indice") {
    for (const [id, texte] of Object.entries(mc.saisies))
      (mc.recus[mc.paires[id]] = mc.recus[mc.paires[id]] || []).push(texte);
    mc.phase = "verrouillage"; mc.saisies = {};
  } else if (mc.phase === "verrouillage") {
    if (mc.tour >= 5) corrClore(p, mc);
    else { mc.tour++; mc.phase = "indice"; mc.saisies = {}; }
  }
  mc.debut = Date.now();
}


// --- Le Défi des formes : vérification géométrique côté serveur ---
const fTaille = u => [Math.max(...u.map(a => a[0])) + 1, Math.max(...u.map(a => a[1])) + 1];
const fNorm = u => { const x = Math.min(...u.map(a => a[0])), y = Math.min(...u.map(a => a[1]));
  return u.map(a => [a[0] - x, a[1] - y, a[2]]); };
const fTourne = u => { const h = fTaille(u)[1]; return fNorm(u.map(([x, y, k]) => [h - 1 - y, x, (k + 1) % 4])); };
const fMiroir = u => { const w = fTaille(u)[0]; return fNorm(u.map(([x, y, k]) => [w - 1 - x, y, [0, 3, 2, 1][k]])); };
const fForme = (piece, e) => { let u = piece.base; if (e.m) u = fMiroir(u);
  for (let i = 0; i < e.r; i++) u = fTourne(u); return u; };
function formesScore(fig, ps, restant) {
  const cle = (x, y, k) => x + "," + y + "," + k;
  const but = new Set(fig.cible.map(([x, y, k]) => cle(x + fig.ox, y + fig.oy, k)));
  const cases = i => { const u = fForme(fig.pieces[i], ps[i])
      .map(([x, y, k]) => cle(x + ps[i].x, y + ps[i].y, k));
    return { u, dedans: u.filter(c => but.has(c)).length }; };
  const permis = i => { const a = cases(i); if (!a.dedans) return true;
    if (a.dedans < a.u.length) return false;
    const S = new Set(a.u);
    return ps.every((q, j) => j === i || !cases(j).u.some(c => S.has(c))); };
  const placees = ps.filter((q, i) => { const a = cases(i);
    return a.dedans === a.u.length && permis(i); }).length;
  const pris = new Set(); let dehors = 0, chev = 0;
  ps.forEach((q, i) => { for (const c of cases(i).u) {
    if (!but.has(c)) dehors++; else if (pris.has(c)) chev++; else pris.add(c); } });
  const complet = !dehors && !chev && pris.size === but.size;
  return complet ? 100 * (fig.diff + 1) + 2 * Math.max(0, Math.round(restant))
                 : placees * (5 * placees + 15) / 2;
}

function cloreManche(p) {
  const mc = p.mancheEnCours;
  if (!mc || mc.close) { marquerFinPartie(p); return; }
  if (mc.type === "espion") { avancerEspion(p); marquerFinPartie(p); return; }
  if (mc.type === "correspondant" && !mc.close) { corrAvancer(p, mc); marquerFinPartie(p); return; }
  if (mc.type === "lynx" && mc.phase === "voir") { mc.phase = "jeu"; mc.debut = Date.now(); return; }
  if (mc.type === "boules") {
    // Clôture par l'animateur (ou changement de jeu / fin de session) :
    // points selon la MEILLEURE progression atteinte (10 pts par boule,
    // max 120 sans réussite complète), temps réel écoulé pour le
    // maillon faible. Jamais un écran figé sans résultat.
    const ecoule = Math.round(Math.max(0, (Date.now() - mc.debut) / 1000) * 10) / 10;
    for (const part of p.participants) {
      if (mc.reponses[part.id]) continue;
      const e = mc.etats[part.id] || { meilleur: 0 };
      mc.reponses[part.id] = { valeur: (e.meilleur || 0) + "/13 (meilleure progression)",
        gains: (e.meilleur || 0) * 10, ecoule };
    }
  }
  mc.close = true; mc.fermeLe = Date.now();
  capturerManche(p);
  // Fin de partie (règle générale de Jean) : après la manche 3, la partie
  // est terminée pour tous les jeux. Elle ne recommence pas à Facile.
  marquerFinPartie(p);
  for (const [id, r] of Object.entries(mc.reponses)) {
    if (r.credite) continue; // déjà crédité à la validation (L’Œil de Lynx)
    const part = p.participants.find(x => x.id === id);
    if (part) part.points += r.gains;
  }
}
// Clôture automatique L’Œil de Lynx à la fin du temps : la manche se
// révèle toute seule, jamais un écran figé sans points ni résultat.
function programmerClotureLynx(p, mc) {
  const delai = mc.debut + mc.duree * 1000 + 2000 - Date.now();
  setTimeout(() => {
    if (p.mancheEnCours === mc && !mc.close && mc.phase === "jeu") {
      cloreManche(p); sauvegarder(); diffuser(p.code);
    }
  }, Math.max(0, delai));
}
// Clôture automatique du Trait impossible à la fin du temps : la manche
// se révèle toute seule (solution + résultats), jamais un écran figé où
// « Abandonner » serait refusé en silence après le temps écoulé.
// Les 13 Boules n'ont AUCUNE clôture automatique par le temps : c'est
// l'animateur qui met fin au jeu, selon son public (Jean, 2027-01-01).
function programmerClotureTrait(p, mc) {
  const delai = mc.debut + mc.duree * 1000 + 2000 - Date.now();
  setTimeout(() => {
    if (p.mancheEnCours === mc && !mc.close) {
      cloreManche(p); sauvegarder(); diffuser(p.code);
    }
  }, Math.max(0, delai));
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
  if (url === "/api/sante") return json(res, 200, { ok: true, app: "THE ARENA", espaces: ["admin", "animateur", "tv", "jouer"], demarreLe: DEMARRE_LE, parties: Object.keys(parties).length, stockage: stockageDurable ? "postgres-durable" : "fichier-local" });


  // --- Comptes ---
  if (url === "/api/compte/inscription" && req.method === "POST") {
    const b = await corps(req);
    if (!b.conditions) return json(res, 400, { erreur: "Vous devez accepter les conditions d’utilisation." });
    const r = nouveauCompte(b, "utilisateur"); // jamais administrateur
    if (r.erreur) return json(res, 400, r);
    creerSession(res, r.utilisateur);
    return json(res, 201, { utilisateur: utilisateurPublic(r.utilisateur),
      message: "Compte créé ! Bienvenue dans THE ARENA." });
  }
  if (url === "/api/compte/proprietaire" && req.method === "POST") {
    // Création du compte propriétaire : possible une seule fois, tant
    // qu'aucun administrateur n'existe. Ensuite, route définitivement fermée.
    if (comptes.utilisateurs.some(u => u.role === "administrateur"))
      return json(res, 403, { erreur: "Le compte propriétaire existe déjà. Accès refusé." });
    const b = await corps(req);
    const r = nouveauCompte(b, "administrateur");
    if (r.erreur) return json(res, 400, r);
    r.utilisateur.courrielVerifie = true; sauvegarderComptes();
    creerSession(res, r.utilisateur);
    return json(res, 201, { utilisateur: utilisateurPublic(r.utilisateur),
      message: "Compte propriétaire créé. Vous êtes l’administrateur de THE ARENA." });
  }
  if (url === "/api/compte/connexion" && req.method === "POST") {
    const b = await corps(req);
    const ident = String(b.identifiant || "").trim().toLowerCase();
    const u = comptes.utilisateurs.find(x =>
      x.courriel === ident || x.pseudo.toLowerCase() === ident);
    if (!u || !crypto.timingSafeEqual(Buffer.from(empreinte(b.motDePasse || "", u.sel)),
        Buffer.from(u.empreinte)))
      return json(res, 401, { erreur: "Identifiant ou mot de passe incorrect." });
    creerSession(res, u);
    return json(res, 200, { utilisateur: utilisateurPublic(u) });
  }
  if (url === "/api/compte/deconnexion" && req.method === "POST") {
    const jeton = jetonConnexion(req);
    annulerFermeture(jeton);
    if (jeton && comptes.sessions[jeton]) { delete comptes.sessions[jeton]; sauvegarderComptes(); }
    res.setHeader("Set-Cookie", "arena_session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0");
    return json(res, 200, { ok: true });
  }
  if (url === "/api/compte/fermeture-page" && req.method === "POST") {
    // Signal pagehide : la page se ferme ou se recharge. On attend un court
    // délai de grâce ; si une page du compte réapparaît (rechargement ou
    // autre onglet, via /api/compte/moi), la fermeture est annulée. Sinon,
    // la connexion est invalidée côté serveur. Session Arena intacte.
    const jeton = jetonConnexion(req);
    if (jeton && comptes.sessions[jeton] && !fermeturesEnAttente.has(jeton)) {
      const t = setTimeout(() => {
        fermeturesEnAttente.delete(jeton);
        if (comptes.sessions[jeton]) { delete comptes.sessions[jeton]; sauvegarderComptes(); }
      }, 12000);
      if (t.unref) t.unref();
      fermeturesEnAttente.set(jeton, t);
    }
    return json(res, 200, { ok: true });
  }
  if (url === "/api/compte/moi" && req.method === "GET") {
    const u = utilisateurConnecte(req);
    // Convertit aussi un ancien cookie persistant (30 jours) en cookie de
    // session du navigateur, pour les connexions d'avant ce correctif.
    if (u) cookieSession(res, jetonConnexion(req));
    return json(res, 200, { utilisateur: utilisateurPublic(u),
      proprietaireExiste: comptes.utilisateurs.some(x => x.role === "administrateur") });
  }
  if (url === "/api/compte/profil" && req.method === "POST") {
    const u = utilisateurConnecte(req);
    if (!u) return json(res, 401, { erreur: "Connectez-vous d’abord." });
    const b = await corps(req);
    // Seuls le nom et le mot de passe sont modifiables. Le rôle, le courriel
    // et le pseudo ne peuvent pas être changés par cette route.
    if (b.nom) u.nom = String(b.nom).trim().slice(0, 80);
    if (b.nouveauMotDePasse) {
      if (!crypto.timingSafeEqual(Buffer.from(empreinte(b.motDePasseActuel || "", u.sel)),
          Buffer.from(u.empreinte)))
        return json(res, 401, { erreur: "Mot de passe actuel incorrect." });
      if (!motDePasseValide(b.nouveauMotDePasse))
        return json(res, 400, { erreur: "Mot de passe sécurisé : au moins 8 caractères, avec une lettre et un chiffre." });
      u.sel = crypto.randomBytes(16).toString("hex");
      u.empreinte = empreinte(b.nouveauMotDePasse, u.sel);
    }
    sauvegarderComptes();
    return json(res, 200, { utilisateur: utilisateurPublic(u) });
  }
  if (url === "/api/compte/mot-de-passe-oublie" && req.method === "POST") {
    const b = await corps(req);
    const u = comptes.utilisateurs.find(x => x.courriel === String(b.courriel || "").trim().toLowerCase());
    if (u) { u.jetonReinitialisation = crypto.randomBytes(24).toString("hex"); sauvegarderComptes(); }
    // Réponse identique que le compte existe ou non (pas d'énumération).
    return json(res, 200, { message: "Si un compte existe avec cette adresse, un lien de réinitialisation sera envoyé. " +
      "Note : l’envoi de courriels n’est pas encore branché sur ce serveur; le propriétaire peut vous aider depuis l’espace administrateur." });
  }
  if (url === "/api/compte/reinitialiser" && req.method === "POST") {
    const b = await corps(req);
    const u = comptes.utilisateurs.find(x => x.jetonReinitialisation &&
      x.jetonReinitialisation === String(b.jeton || ""));
    if (!u) return json(res, 400, { erreur: "Lien de réinitialisation invalide ou expiré." });
    if (!motDePasseValide(b.nouveauMotDePasse))
      return json(res, 400, { erreur: "Mot de passe sécurisé : au moins 8 caractères, avec une lettre et un chiffre." });
    u.sel = crypto.randomBytes(16).toString("hex");
    u.empreinte = empreinte(b.nouveauMotDePasse, u.sel);
    u.jetonReinitialisation = null; sauvegarderComptes();
    return json(res, 200, { message: "Mot de passe changé. Vous pouvez vous connecter." });
  }
  if (url === "/api/compte/mes-sessions" && req.method === "GET") {
    const u = utilisateurConnecte(req);
    if (!u) return json(res, 401, { erreur: "Connectez-vous d’abord." });
    return json(res, 200, { sessions: Object.values(parties)
      .filter(p => p.proprietaire === u.id)
      .map(p => ({ code: p.code, jeu: p.jeu, niveau: p.niveau, etat: p.etat,
        participants: p.participants.length, creeeLe: p.creeeLe })) });
  }
  if (url === "/api/admin/comptes" && req.method === "GET") {
    const u = utilisateurConnecte(req);
    if (!u || u.role !== "administrateur")
      return json(res, 403, { erreur: "Accès refusé : espace réservé au propriétaire de THE ARENA." });
    return json(res, 200, { comptes: comptes.utilisateurs.map(utilisateurPublic),
      limites: limitesPlan(), prix: prixPremium() });
  }
  if (url === "/api/admin/plan" && req.method === "POST") {
    // Bascule gratuit/premium à la main par le propriétaire, en attendant
    // le paiement en ligne. Réservé à l'administrateur, vérifié ici.
    const u = utilisateurConnecte(req);
    if (!u || u.role !== "administrateur")
      return json(res, 403, { erreur: "Accès refusé : seul le propriétaire peut changer le plan d’un compte." });
    const b = await corps(req);
    const cible = comptes.utilisateurs.find(x => x.id === String(b.id || ""));
    if (!cible) return json(res, 404, { erreur: "Compte introuvable." });
    if (cible.role === "administrateur")
      return json(res, 400, { erreur: "Le compte propriétaire est illimité, son plan ne se change pas." });
    if (!["gratuit", "premium"].includes(b.plan))
      return json(res, 400, { erreur: "Plan inconnu : choisissez « gratuit » ou « premium »." });
    cible.plan = b.plan;
    if (b.plan === "gratuit") cible.premiumJusquau = null;
    else if (b.duree === "mois" || b.duree === "annee") {
      // Accordé à la main pour 1 mois ou 1 an ; prolonge depuis
      // l'expiration en cours si le premium est encore actif.
      const base = premiumActif(cible) && cible.premiumJusquau
        ? new Date(cible.premiumJusquau) : new Date();
      if (b.duree === "mois") base.setMonth(base.getMonth() + 1);
      else base.setFullYear(base.getFullYear() + 1);
      cible.premiumJusquau = base.toISOString();
    } else cible.premiumJusquau = null; // premium sans expiration
    sauvegarderComptes();
    return json(res, 200, { compte: utilisateurPublic(cible),
      message: cible.nom + " est maintenant au plan " + b.plan +
        (cible.premiumJusquau ? " jusqu’au " +
          new Date(cible.premiumJusquau).toLocaleDateString("fr-CA") + "." : ".") });
  }
  if (url === "/api/admin/limites" && req.method === "POST") {
    // Réglage des limites du plan gratuit sans toucher au code.
    const u = utilisateurConnecte(req);
    if (!u || u.role !== "administrateur")
      return json(res, 403, { erreur: "Accès refusé : seul le propriétaire peut régler les limites du plan gratuit." });
    const b = await corps(req);
    comptes.limites = { participantsGratuit: b.participantsGratuit,
      sessionsActivesGratuit: b.sessionsActivesGratuit };
    normaliserLimites();
    sauvegarderComptes();
    return json(res, 200, { limites: limitesPlan(),
      message: "Limites du plan gratuit enregistrées : " +
        comptes.limites.participantsGratuit + " participants par session, " +
        comptes.limites.sessionsActivesGratuit + " session(s) active(s) à la fois." });
  }
  if (url === "/api/admin/prix" && req.method === "POST") {
    // Prix premium modifiables par le propriétaire (5 $/mois, 45 $/an
    // par défaut, modèle de Jean).
    const u = utilisateurConnecte(req);
    if (!u || u.role !== "administrateur")
      return json(res, 403, { erreur: "Accès refusé : seul le propriétaire peut régler les prix premium." });
    const b = await corps(req);
    comptes.prix = { mensuel: b.mensuel, annuel: b.annuel };
    normaliserPrix();
    sauvegarderComptes();
    return json(res, 200, { prix: prixPremium(),
      message: "Prix premium enregistrés : " + comptes.prix.mensuel +
        " $/mois ou " + comptes.prix.annuel + " $/an." });
  }

  if (url === "/api/admin/devinettes" && req.method === "GET") {
    // Banque complète, réservée au propriétaire : lire intégralement
    // chaque question, son état et son explication avant de décider.
    const u = utilisateurConnecte(req);
    if (!u || u.role !== "administrateur")
      return json(res, 403, { erreur: "Accès refusé : seul le propriétaire peut gérer les devinettes." });
    const compte = etat => banqueDevinettes.filter(x => x.etat === etat).length;
    return json(res, 200, { questions: banqueDevinettes,
      categories: DEVINETTES_CATEGORIES, niveaux: NIVEAUX,
      comptes: { total: banqueDevinettes.length, attente: compte("attente"),
        approuvees: compte("approuvee"), refusees: compte("refusee") } });
  }
  if (url === "/api/admin/devinettes" && req.method === "POST") {
    // Approuver, refuser ou modifier une question, individuellement.
    // Sauvegarde automatique (Neon/fichier) confirmée dans la réponse.
    const u = utilisateurConnecte(req);
    if (!u || u.role !== "administrateur")
      return json(res, 403, { erreur: "Accès refusé : seul le propriétaire peut gérer les devinettes." });
    const b = await corps(req);
    const existante = banqueDevinettes.find(x => x.id === String(b.id || ""));
    const candidate = validerDevinette({ ...(existante || {}), ...b,
      id: existante ? existante.id : "p" + Date.now().toString(36) });
    if (!candidate)
      return json(res, 400, { erreur: "Question invalide : énoncé, 4 choix différents et bonne réponse sont obligatoires." });
    if (existante) Object.assign(existante, candidate);
    else banqueDevinettes.push(candidate);
    if (!sauvegarderDevinettes())
      return json(res, 500, { erreur: "Sauvegarde impossible, réessayez." });
    const q = existante || candidate;
    return json(res, 200, { question: q,
      message: "✅ Sauvegardé : « " + (q.titre || q.q.slice(0, 60)) + " » est " +
        (q.etat === "approuvee" ? "approuvée (disponible en partie)."
          : q.etat === "refusee" ? "refusée (jamais tirée en partie)."
          : "en attente d’approbation.") });
  }

  if (url === "/api/admin/cadenas" && req.method === "GET") {
    // Banque du Code du cadenas, réservée au propriétaire : lire
    // chaque puzzle, sa solution et son explication.
    const u = utilisateurConnecte(req);
    if (!u || u.role !== "administrateur")
      return json(res, 403, { erreur: "Accès refusé : seul le propriétaire peut gérer les puzzles du cadenas." });
    return json(res, 200, { puzzles: CADENAS_BANQUE.map(x =>
      ({ ...x, desactive: cadenasDesactives.has(x.id) })),
      niveaux: NIVEAUX,
      comptes: { total: CADENAS_BANQUE.length,
        actifs: CADENAS_BANQUE.length - cadenasDesactives.size,
        desactives: cadenasDesactives.size } });
  }
  if (url === "/api/admin/cadenas" && req.method === "POST") {
    // Désactiver / réactiver un puzzle, individuellement. Persisté.
    const u = utilisateurConnecte(req);
    if (!u || u.role !== "administrateur")
      return json(res, 403, { erreur: "Accès refusé : seul le propriétaire peut gérer les puzzles du cadenas." });
    const b = await corps(req);
    const puzzle = CADENAS_BANQUE.find(x => x.id === String(b.id || ""));
    if (!puzzle) return json(res, 404, { erreur: "Puzzle introuvable." });
    if (b.desactive) cadenasDesactives.add(puzzle.id);
    else cadenasDesactives.delete(puzzle.id);
    if (!sauvegarderCadenas())
      return json(res, 500, { erreur: "Sauvegarde impossible, réessayez." });
    return json(res, 200, { puzzle: { ...puzzle,
        desactive: cadenasDesactives.has(puzzle.id) },
      message: "✅ Sauvegardé : le puzzle " + puzzle.id + " (" +
        NIVEAUX[puzzle.niveau] + ", code " + puzzle.sol + ") est " +
        (cadenasDesactives.has(puzzle.id)
          ? "désactivé (jamais tiré en partie)."
          : "actif (disponible en partie).") });
  }

  if (url === "/api/parties" && req.method === "POST") {
    const proprietaire = utilisateurConnecte(req);
    if (!proprietaire) return json(res, 401, { erreur: "Connectez-vous à votre compte d’animateur pour créer un code et commencer la partie." });
    const b = await corps(req);
    const chaisesDemandees = [...new Set((Array.isArray(b.chaises) ? b.chaises : [])
      .map(x => String(x).trim().slice(0, 24)).filter(Boolean))].slice(0, 40);
    if (!estIllimite(proprietaire)) {
      // Plan gratuit : une seule session active à la fois (choix à
      // valider par Jean) et chaises limitées comme les participants.
      const limites = limitesPlan();
      const actives = Object.values(parties).filter(p =>
        p.proprietaire === proprietaire.id && p.etat !== "terminee");
      if (actives.length >= limites.sessionsActivesGratuit)
        return json(res, 409, { erreur: "Plan gratuit : vous avez déjà une session en cours (code " +
          actives[0].code + "). Terminez-la avec « Terminer la session » avant d’en créer une autre, " +
          "ou passez au plan premium pour ouvrir plusieurs sessions." });
      if (chaisesDemandees.length > limites.participantsGratuit)
        return json(res, 409, { erreur: "Plan gratuit : " + limites.participantsGratuit +
          " chaises maximum pour Mon Correspondant (vous en avez écrit " + chaisesDemandees.length +
          "). Réduisez la liste, ou passez au plan premium pour accueillir plus de monde." });
    }
    let code; do { code = String(100000 + crypto.randomInt(900000)); } while (parties[code]);
    const jeuDemande = String(b.jeu || "Mon Correspondant").slice(0, 60);
    parties[code] = {
      code, jeu: jeuDemande,
      niveau: JEUX_SANS_NIVEAU.has(jeuDemande) ? "Facile" :
        (["Facile", "Intermédiaire", "Expert"].includes(b.niveau) ? b.niveau : "Facile"),
      // Tous les jeux en direct : exactement 3 manches, puis arrêt.
      // Exception Devinettes : l'animateur choisit le nombre de questions.
      manches: jeuDemande === JEU_DEVINETTES
        ? Math.min(30, Math.max(1, parseInt(b.manches) || 10))
        : jeuDemande === JEU_BOULES ? 1
        : JEUX_3_MANCHES.has(jeuDemande) ? 3 :
        Math.min(20, Math.max(1, parseInt(b.manches) || 3)),
      etat: "attente", manche: 0, lancements: 0, partieTerminee: false,
      traitLancements: 0, traitDerniereFigure: null,
      traitTerminee: false, creeeLe: new Date().toISOString(), participants: [], proprietaire: proprietaire.id,
      inscriptionOuverte: true, historiquePartie: [], maillon: null, historiqueMaillons: [], devinettesVues: [], cadenasVus: [],
      // Mon Correspondant : noms déjà écrits sur les chaises, visibles de tous.
      chaises: chaisesDemandees,
    };
    sauvegarder();
    return json(res, 201, vuePublique(parties[code]));
  }

  const m = url.match(/^\/api\/parties\/(\d{6})(\/.*)?$/);
  if (!m) return json(res, 404, { erreur: "Route inconnue" });
  const p = parties[m[1]];
  if (!p) return json(res, 404, { erreur: "Partie introuvable. Vérifiez le code, ou demandez-en un nouveau à l’animateur : la partie a peut-être été fermée, ou le serveur a redémarré." });
  const sous = m[2] || "";

  if (sous === "" && req.method === "GET") return json(res, 200, vuePublique(p));

  if (sous === "/rejoindre" && req.method === "POST") {
    const b = await corps(req);
    const prenom = String(b.prenom || "").trim().slice(0, 24);
    if (!prenom) return json(res, 400, { erreur: "Entrez votre prénom ou pseudonyme." });
    if (p.etat === "terminee") return json(res, 409, { erreur: "Cette session est terminée." });
    // Inscription terminée par l'animateur : aucun NOUVEAU participant ne
    // peut entrer. Un participant déjà inscrit qui se reconnecte avec le
    // même appareil retrouve sa place et ses points.
    const dejaInscrit = b.appareil &&
      p.participants.some(x => x.appareil === b.appareil);
    if (!dejaInscrit && (p.inscriptionOuverte === false ||
        (p.mancheEnCours && !p.mancheEnCours.close)))
      return json(res, 409, { erreur: "L’inscription à cette session est terminée. " +
        "Demandez à l’animateur de rouvrir l’inscription pour vous laisser entrer." });
    // Plan gratuit : maximum 10 participants (limite réglable par le
    // propriétaire). Une reconnexion ne compte jamais double.
    const limiteParticipants = limiteParticipantsSession(p);
    if (!dejaInscrit && limiteParticipants != null &&
        p.participants.length >= limiteParticipants)
      return json(res, 409, { erreur: "Cette session gratuite est complète : " +
        limiteParticipants + " participants maximum. L’animateur peut passer " +
        "au plan premium pour accueillir plus de monde." });
    // Mon Correspondant : on entre le nom écrit sur sa chaise, visible de tous.
    let nomChaise = prenom;
    if ((p.chaises || []).length) {
      const trouvee = p.chaises.find(c => c.toLowerCase() === prenom.toLowerCase());
      if (!trouvee) return json(res, 400, { erreur:
        "Ce nom n’est pas sur une chaise. Entrez le nom écrit sur votre chaise : " +
        p.chaises.join(", ") + "." });
      nomChaise = trouvee;
      const prise = p.participants.find(x =>
        x.prenom.toLowerCase() === trouvee.toLowerCase() && x.appareil !== b.appareil);
      if (prise) return json(res, 409, { erreur:
        "La chaise « " + trouvee + " » est déjà prise. Vérifiez le nom sur votre chaise." });
    }
    // Reconnexion : même identifiant d'appareil = même participant, points conservés.
    let part = b.appareil ? p.participants.find(x => x.appareil === b.appareil) : null;
    if (!part) {
      part = { id: crypto.randomUUID(), prenom: nomChaise, points: 0, appareil: b.appareil || null };
      p.participants.push(part);
    } else { part.prenom = nomChaise; }
    sauvegarder(); diffuser(p.code);
    return json(res, 200, { participant: { id: part.id, prenom: part.prenom, points: part.points }, partie: vuePublique(p) });
  }


  if (["/controle", "/manche", "/retirer"].includes(sous) && req.method === "POST") {
    const u = utilisateurConnecte(req);
    if (!u) return json(res, 401, { erreur: "Connectez-vous à votre compte pour diriger cette session." });
    if (p.proprietaire && p.proprietaire !== u.id && u.role !== "administrateur")
      return json(res, 403, { erreur: "Cette session appartient à un autre utilisateur." });
  }
  if (sous === "/controle" && req.method === "POST") {
    const b = await corps(req);
    const transitions = { demarrer: "en-cours", pause: "pause", reprendre: "en-cours", terminer: "terminee", manche: null, clore: null, "changer-jeu": null, "fermer-inscription": null, "rouvrir-inscription": null, "terminer-partie": null, "maillon-lancer-vote": null, "maillon-clore-vote": null, "maillon-designer": null, "maillon-gage": null, "maillon-accompli": null, "maillon-passer": null };
    if (!(b.action in transitions)) return json(res, 400, { erreur: "Action inconnue" });
    // Une session terminée est terminée pour de bon : aucun contrôle
    // (changer de jeu, démarrer, manche…) ne la ressuscite. Seul
    // « terminer » répété est accepté, sans effet.
    if (p.etat === "terminee" && b.action !== "terminer")
      return json(res, 409, { erreur: "🏁 Cette session est terminée. " +
        "Ouvrez une nouvelle session pour recommencer une soirée." });
    if (b.action === "fermer-inscription") {
      // Le code et le QR disparaissent des écrans animateur et télévision;
      // plus aucun nouveau participant ne peut entrer.
      p.inscriptionOuverte = false;
    }
    else if (b.action === "rouvrir-inscription") {
      // Revenir au code pour inscrire d'autres personnes.
      if (p.etat === "terminee") return json(res, 409, { erreur: "Cette session est terminée." });
      p.inscriptionOuverte = true;
      if (!p.mancheEnCours) p.etat = "attente";
    }
    if (b.action.startsWith("maillon-")) {
      const m = p.maillon;
      if (!m || m.etat === "aucun")
        return json(res, 409, { erreur: "Aucun maillon faible à gérer pour cette partie." });
      if (b.action === "maillon-lancer-vote") {
        if (m.candidats.length < 2 || m.etat !== "candidats")
          return json(res, 409, { erreur: "Le vote sert quand plusieurs candidats sont à égalité." });
        m.etat = "vote";
      } else if (b.action === "maillon-clore-vote") {
        // On vote pour SAUVER (précision de Jean) : les plus sauvés sont
        // épargnés, le moins sauvé devient LE maillon faible. Égalité du
        // moins sauvé : l'animateur tranche parmi eux.
        if (m.etat !== "vote")
          return json(res, 409, { erreur: "Le vote de sauvetage n’est pas ouvert." });
        const compte = {};
        for (const v of Object.values(m.votes)) compte[v] = (compte[v] || 0) + 1;
        const min = Math.min(...m.candidats.map(c => compte[c.id] || 0));
        const moinsSauves = m.candidats.filter(c => (compte[c.id] || 0) === min);
        if (moinsSauves.length === 1) { m.designe = moinsSauves[0].id; m.etat = "designe"; }
        else m.etat = "vote-clos";
      } else if (b.action === "maillon-designer") {
        if (!m.candidats.some(c => c.id === b.participant))
          return json(res, 400, { erreur: "Choisissez le maillon faible parmi les candidats à égalité." });
        if (m.etat === "vote-clos") {
          const compte = {};
          for (const v of Object.values(m.votes)) compte[v] = (compte[v] || 0) + 1;
          const min = Math.min(...m.candidats.map(c => compte[c.id] || 0));
          if ((compte[b.participant] || 0) !== min)
            return json(res, 409, { erreur: "Ce candidat a été sauvé par le vote : tranchez parmi les moins sauvés." });
        }
        if (!["candidats", "vote", "vote-clos", "designe"].includes(m.etat))
          return json(res, 409, { erreur: "Le moment du maillon faible est déjà terminé pour cette partie." });
        m.designe = b.participant; m.etat = "designe";
      } else if (b.action === "maillon-gage") {
        if (!m.designe) return json(res, 409, { erreur: "Désignez d’abord le maillon faible." });
        const gage = String(b.gage || "").trim().slice(0, 120);
        if (!gage) return json(res, 400, { erreur: "Choisissez ou écrivez le défi (danse, chanson, défi du public…)." });
        m.gage = gage;
      } else if (b.action === "maillon-accompli") {
        if (!m.designe) return json(res, 409, { erreur: "Désignez d’abord le maillon faible." });
        m.etat = "accompli"; archiverMaillon(p);
      } else if (b.action === "maillon-passer") {
        if (!["candidats", "vote", "vote-clos", "designe"].includes(m.etat))
          return json(res, 409, { erreur: "Le moment du maillon faible est déjà terminé pour cette partie." });
        m.etat = "passe"; archiverMaillon(p);
      }
    }
    else if (b.action === "changer-jeu") {
      // Plan gratuit : les chaises de Mon Correspondant sont limitées
      // comme les participants. Vérifié AVANT de toucher à la partie.
      const nouvellesChaises = [...new Set((Array.isArray(b.chaises) ? b.chaises : [])
        .map(x => String(x).trim().slice(0, 24)).filter(Boolean))].slice(0, 40);
      const limiteChaises = limiteParticipantsSession(p);
      if (limiteChaises != null && nouvellesChaises.length > limiteChaises)
        return json(res, 409, { erreur: "Plan gratuit : " + limiteChaises +
          " chaises maximum pour Mon Correspondant (vous en avez écrit " +
          nouvellesChaises.length + "). Réduisez la liste, ou passez au plan " +
          "premium pour accueillir plus de monde." });
      // Même session Arena, même code : on change de jeu sans que personne
      // ait à rescanner. Participants et points de la soirée sont conservés.
      cloreManche(p);
      archiverMaillon(p); // maillon non résolu : conservé dans l'historique
      p.historiquePartie = []; p.maillon = null;
      p.jeu = String(b.jeu || "THE ARENA — Salle d’attente").slice(0, 80);
      if (JEUX_SANS_NIVEAU.has(p.jeu)) p.niveau = "Facile";
      else if (["Facile", "Intermédiaire", "Expert"].includes(b.niveau)) p.niveau = b.niveau;
      p.manches = p.jeu === JEU_DEVINETTES
        ? Math.min(30, Math.max(1, parseInt(b.manches) || 10))
        : p.jeu === JEU_BOULES ? 1
        : JEUX_3_MANCHES.has(p.jeu) ? 3 :
        Math.min(20, Math.max(1, parseInt(b.manches) || p.manches || 3));
      p.chaises = nouvellesChaises;
      p.manche = 0; p.mancheEnCours = null; p.etat = "attente";
      p.devinettesVues = []; // nouvelle partie : aucune devinette répétée
      p.cadenasVus = []; // ni puzzle du cadenas répété
      p.lancements = 0; p.partieTerminee = false;
      p.traitLancements = 0; p.traitDerniereFigure = null; p.traitTerminee = false;
    }
    else if (b.action === "terminer-partie") {
      // Devinettes et 13 Boules : l'animateur arrête quand il veut
      // (demandes de Jean). La manche en cours se clôt avec ses
      // résultats, puis page de résultats ; session toujours ouverte.
      if (!jeuAnimateurDecide(p.jeu))
        return json(res, 409, { erreur: "« Terminer la partie » sert aux Devinettes et aux 13 Boules : " +
          "pour les autres jeux, la partie s’arrête après les 3 manches, " +
          "ou changez de jeu dans le menu ☰." });
      if (p.jeu === JEU_BOULES && !p.mancheEnCours)
        return json(res, 409, { erreur: "Lancez d’abord la partie des 13 Boules." });
      cloreManche(p);
      p.partieTerminee = true; p.etat = "en-cours";
      preparerMaillon(p);
    }
    else if (b.action === "clore") { cloreManche(p); }
    else if (b.action === "manche") {
      // Après les 3 manches, la partie est arrêtée pour tous les jeux :
      // pas de manche 4, pas de retour à Facile.
      if ((JEUX_3_MANCHES.has(p.jeu) || jeuAnimateurDecide(p.jeu)) &&
          (p.partieTerminee || rangPartie(p) >= totalManchesPartie(p))) {
        // 13 Boules en cours : « Manche suivante » ne termine pas le jeu,
        // seul l'animateur le fait avec « Terminer la partie ».
        if (p.mancheEnCours && !p.mancheEnCours.close && !p.partieTerminee)
          return json(res, 409, { erreur: "La partie de " + p.jeu + " est en cours : " +
            "l’animateur la termine avec « Terminer la partie » quand il le décide." });
        cloreManche(p); marquerFinPartie(p); p.partieTerminee = true;
        sauvegarder(); diffuser(p.code);
        return json(res, 409, { erreur: messagePartieTerminee(p) });
      }
      cloreManche(p); p.mancheEnCours = null; p.etat = "en-cours";
    }
    // « Manche suivante » prépare seulement : c'est le lancement qui avance
    // le numéro de manche, sinon on sautait un numéro (et un niveau).
    else if (b.action !== "fermer-inscription" && b.action !== "rouvrir-inscription") {
      if (b.action === "terminer") { cloreManche(p); archiverMaillon(p); } // résultats figés, puis soirée finie
      p.etat = transitions[b.action];
      if (b.action === "demarrer" || b.action === "terminer") p.inscriptionOuverte = false;
    }
    sauvegarder(); diffuser(p.code);
    return json(res, 200, vuePublique(p));
  }

  // Lancer une manche : l'animateur publie le défi, le serveur garde le
  // secret (bonne réponse) et calcule les scores. Types : "choix"
  // (question + options) et "reflexe" (arrêter la voiture sur la cible).
  if (sous === "/manche" && req.method === "POST") {
    const b = await corps(req);
    if (p.etat === "terminee")
      return json(res, 409, { erreur: "🏁 Cette session est terminée. " +
        "Ouvrez une nouvelle session pour recommencer une soirée." });
    const jeu3 = JEUX_3_MANCHES.has(p.jeu);
    const devinettes = p.jeu === JEU_DEVINETTES;
    const rang = rangPartie(p);
    if ((jeu3 || jeuAnimateurDecide(p.jeu)) &&
        (p.partieTerminee || rang >= totalManchesPartie(p))) {
      // Partie en cours (13 Boules) : refus clair, sans la terminer.
      if (p.mancheEnCours && !p.mancheEnCours.close && !p.partieTerminee)
        return json(res, 409, { erreur: "La partie de " + p.jeu + " est déjà en cours : " +
          "l’animateur la termine avec « Terminer la partie » quand il le décide." });
      marquerFinPartie(p); p.partieTerminee = true;
      sauvegarder(); diffuser(p.code);
      return json(res, 409, { erreur: messagePartieTerminee(p) });
    }
    cloreManche(p);
    // Le niveau du formulaire ne fige plus la partie : le rang de la
    // manche fixe le niveau (1 Facile, 2 Intermédiaire, 3 Expert).
    // Devinettes : progression par tiers des questions choisies.
    if (devinettes) p.niveau = NIVEAUX[niveauDevinettes(rang, totalManchesPartie(p))];
    else if (jeu3 && !JEUX_SANS_NIVEAU.has(p.jeu)) p.niveau = NIVEAUX[rang];
    const erreurProgression = () => json(res, 409, { erreur:
      "Progression de " + p.jeu + " : cette manche doit être " + NIVEAUX[rang] +
      " (manche 1 Facile, manche 2 Intermédiaire, manche 3 Expert)." });
    if (b.type === "boules") {
      const mel = a => a.map(x => [Math.random(), x]).sort((x, y) => x[0] - y[0]).map(x => x[1]);
      const dispositions = {}, etats = {};
      for (const part of p.participants) {
        // Boule 1 en haut, toute seule (position 0) ; les 12 autres en
        // trois rangées de quatre (positions 1-4, 5-8, 9-12), mélangées.
        dispositions[part.id] = [1, ...mel([2,3,4,5,6,7,8,9,10,11,12,13])];
        etats[part.id] = { trouves: 0, meilleur: 0, erreurs: 0, fini: false,
          reussi: false, temps: null, retournees: {} };
      }
      p.mancheEnCours = {
        type: "boules", dispositions, etats,
        couleur: /^#[0-9a-fA-F]{6}$/.test(b.couleur || "") ? b.couleur : COULEUR_BOULES_DEFAUT,
        question: "🟡 Les 13 Boules : la boule 1 est en haut, toute seule. Retournez-la, puis cherchez 2, 3, … jusqu’à 13 dans les trois rangées de quatre. Une mauvaise boule et TOUT se retourne face cachée : on recommence à zéro, même disposition — rappelez-vous où étaient les numéros ! Pas de limite de temps : l’animateur termine le jeu quand il le décide.",
        // Aucune durée imposée (Jean) : duree n'est qu'un plafond interne
        // très large pour les calculs de temps, jamais une limite de jeu.
        duree: 24 * 3600, debut: Date.now(), reponses: {}, close: false,
      };
    } else if (b.type === "son") {
      const bib = Array.isArray(b.bib) ? b.bib.filter(x => x && x.nom && x.cat) : [];
      if (bib.length < 8)
        return json(res, 409, { erreur: "Bibliothèque de sons insuffisante : approuvez au moins 8 sons dans l’espace administrateur." });
      if (jeu3 && b.niv != null && b.niv !== rang) return erreurProgression();
      const niv = jeu3 ? rang : ([0, 1, 2].includes(b.niv) ? b.niv : 0);
      const ep = [1, 2, 3].includes(b.epreuve) ? b.epreuve : rang + 1;
      const mel = a => a.map(x => [Math.random(), x]).sort((x, y) => x[0] - y[0]).map(x => x[1]);
      const parCat = {}; bib.forEach(x => (parCat[x.cat] = parCat[x.cat] || []).push(x));
      const cats = Object.keys(parCat).filter(c => parCat[c].length >= 3);
      let defi = { epreuve: ep, niv }, bonne, rep;
      if (ep === 1) {
        if (!cats.length) return json(res, 409, { erreur: "Il faut une catégorie avec au moins 3 sons approuvés pour le Son intrus." });
        const nb = [4, 5, 6][niv], cat = mel(cats)[0];
        const base = mel(parCat[cat]).slice(0, nb - 1);
        const intrus = mel(bib.filter(x => x.cat !== cat))[0];
        const serie = mel([...base, intrus]);
        defi = { ...defi, sons: serie.map(x => x.i), urls: serie.map(x => x.url || null),
          options: serie.map((x, k) => "Son " + (k + 1)) };
        bonne = "Son " + (serie.indexOf(intrus) + 1);
        rep = intrus.nom + " (catégorie " + intrus.cat + ", les autres : " + cat + ")";
      } else if (ep === 2) {
        const fonds = bib.filter(x => ["Nature", "Aquatique", "Humain", "Mécanique", "Véhicules"].includes(x.cat));
        const fond = mel(fonds.length ? fonds : bib)[0];
        const principal = mel(bib.filter(x => x.i !== fond.i))[0];
        const leurres = mel(bib.filter(x => x.i !== principal.i && x.i !== fond.i)).slice(0, 3);
        defi = { ...defi, sons: [principal.i], urls: [principal.url || null],
          fond: fond.i, fondUrl: fond.url || null,
          gainFond: [.35, .6, .85][niv], gainPrincipal: [1, .75, .55][niv],
          options: mel([principal, ...leurres]).map(x => x.nom) };
        bonne = principal.nom; rep = principal.nom;
      } else {
        const nb = [3, 5, 7][niv];
        const pool = mel(bib).slice(0, Math.max(nb + 2, 6));
        const seq = mel(pool).slice(0, nb);
        defi = { ...defi, sons: seq.map(x => x.i), urls: seq.map(x => x.url || null),
          pool: mel(pool).map(x => x.nom), longueur: nb, options: [] };
        bonne = seq.map(x => x.nom).join(" → "); rep = bonne;
      }
      const noms = ["", "Le Son intrus", "Le Son caché", "La Séquence sonore"];
      p.mancheEnCours = {
        type: "son", defi, bonne, rep, ecoute2: !!b.ecoute2,
        question: "🎧 Son Mystère — " + noms[ep] + " (" + ["Facile", "Intermédiaire", "Expert"][niv] + ")",
        duree: Math.min(300, Math.max(20, +b.temps || 60)),
        debut: Date.now(), reponses: {}, close: false,
      };
    } else if (b.type === "formes") {
      const f = b.figure;
      if (!f || !Array.isArray(f.pieces) || !Array.isArray(f.cible) || !Array.isArray(f.ps0))
        return json(res, 400, { erreur: "Figure invalide." });
      if (jeu3 && f.diff !== rang) return erreurProgression();
      p.mancheEnCours = {
        type: "formes", figure: f,
        question: "🔷 Le Défi des formes — " + (f.nom || "Figure") +
          " : assemblez les pièces dans la silhouette en 60 secondes, puis touchez Valider. Sans validation, 0 point !",
        duree: 60, debut: Date.now(), reponses: {}, close: false,
      };
    } else if (b.type === "correspondant") {
      if (p.participants.length < 5)
        return json(res, 409, { erreur: "Mon Correspondant demande au moins 5 participants." });
      const codes = melange([...Array(80).keys()]);
      const traits = {};
      p.participants.forEach((x, i) => traits[x.id] = corrTraits(codes[i]));
      const impair = p.participants.length % 2 === 1;
      p.mancheEnCours = {
        type: "correspondant", traits, gt: null, paires: {}, recus: {},
        verrous: {}, paris: null, saisies: {}, tour: 0,
        phase: impair ? "question" : "indice",
        cible: ["bleu", "rouge", "vert"][crypto.randomInt(3)],
        question: "💌 Mon Correspondant",
        duree: 600, debut: Date.now(), reponses: {}, close: false,
      };
      if (!impair) { p.mancheEnCours.tour = 1; corrPaires(p, p.mancheEnCours); }
    } else if (b.type === "anneaux") {
      if (!b.L || !Array.isArray(b.L.rings) || !Array.isArray(b.L.links))
        return json(res, 400, { erreur: "Puzzle invalide." });
      if (jeu3 && (b.niv || 0) !== rang) return erreurProgression();
      p.mancheEnCours = {
        type: "anneaux", L: b.L, niv: jeu3 ? rang : (b.niv || 0),
        question: "⭕ Anneaux enchevêtrés : tournez les anneaux pour défaire tous les liens. " +
          "La perle blanche est libre; la perle de couleur attend l’anneau de sa couleur.",
        duree: 180, debut: Date.now(), reponses: {}, close: false,
      };
    } else if (b.type === "trait") {
      if (!b.figure || !Array.isArray(b.figure.P) || !Array.isArray(b.figure.E) || !Array.isArray(b.sol) ||
          ![0, 1, 2].includes(b.figure.niv))
        return json(res, 400, { erreur: "Figure invalide." });
      // Progression demandée par Jean : manche 1 Facile, manche 2
      // Intermédiaire, manche 3 Expert, puis la partie s'arrête. Le niveau
      // du formulaire ne fige plus toutes les manches. Seule exception :
      // une figure précise imposée par l'animateur pour ce lancement ; les
      // manches suivantes reprennent la progression à leur rang. Même
      // imposée, une figure ne peut pas créer une 4e manche.
      const niveauxTrait = ["Facile", "Intermédiaire", "Expert"];
      const rangTrait = rang;
      if (rangTrait >= 3) {
        p.partieTerminee = true; synchroniserTrait(p); p.manches = 3;
        sauvegarder(); diffuser(p.code);
        return json(res, 409, { erreur: messagePartieTerminee(p) });
      }
      const nivAttendu = rangTrait;
      if (!b.figureImposee && b.figure.niv !== nivAttendu)
        return json(res, 409, { erreur: "Progression du Trait impossible : cette manche doit être " +
          niveauxTrait[nivAttendu] + " (manche 1 Facile, manche 2 Intermédiaire, manche 3 Expert)." });
      p.manches = 3; p.traitTerminee = false;
      p.traitDerniereFigure = b.figure.nom || null;
      p.niveau = niveauxTrait[b.figure.niv];
      p.mancheEnCours = {
        type: "trait", figure: b.figure, sol: b.sol, essais: {},
        question: "✏️ Le Trait impossible (" + niveauxTrait[b.figure.niv] + ") — " + (b.figure.nom || "Figure") +
          " : tracez toute la figure d’un seul trait, sans lever le doigt ni repasser sur un segment !",
        duree: [60, 90, 120][b.figure.niv], debut: Date.now(), reponses: {}, close: false,
      };
    } else if (b.type === "lynx") {
      p.mancheEnCours = genererLynx(p, jeu3 ? rang : null);
    } else if (b.type === "espion") {
      if (p.participants.length < 3) return json(res, 409, { erreur: "L’Espion demande au moins 3 participants connectés." });
      const cats = Object.keys(ESPION_CATS).filter(c => p.niveau === "Expert" ? c === "Difficiles" : c !== "Difficiles");
      const categorie = cats[crypto.randomInt(cats.length)];
      const mots = ESPION_CATS[categorie].split(" ");
      const espion = p.participants[crypto.randomInt(p.participants.length)];
      p.mancheEnCours = {
        type: "espion", phase: "indice", categorie,
        question: "🕵️ L’Espion (" + p.niveau + ") — catégorie : " + categorie,
        mot: mots[crypto.randomInt(mots.length)], espions: [espion.id],
        indices: {}, accusations: {}, votes: {}, saisies: {}, reponses: {},
        duree: 300, debut: Date.now(), close: false,
      };
    } else if (b.type === "reflexe") {
      const vitesses = { "Facile": 8, "Intermédiaire": 12, "Expert": 18 }; // % de piste par seconde
      p.mancheEnCours = {
        type: "reflexe", question: "🚗 Réflexe (" + p.niveau + ") : arrêtez la voiture dans la zone d'arrêt !",
        cible: Math.round(55 + Math.random() * 35),
        vitesse: vitesses[p.niveau] || 8,
        duree: 60, debut: Date.now(), reponses: {}, close: false,
      };
    } else if (b.type === "cadenas") {
      // Le Code du cadenas : le serveur tire un puzzle actif du niveau
      // de la manche (1 Facile 3 chiffres, 2 Intermédiaire 3 chiffres
      // plus retors, 3 Expert 4 chiffres), sans répétition dans la
      // partie. Solution et explication restent côté serveur jusqu'à
      // la clôture. Temps généreux : ça demande de la réflexion.
      if (p.jeu !== "Le Code du cadenas")
        return json(res, 409, { erreur: "Ce défi appartient au jeu Le Code du cadenas." });
      if (b.niv != null && b.niv !== rang) return erreurProgression();
      p.cadenasVus = Array.isArray(p.cadenasVus) ? p.cadenasVus : [];
      let pool = cadenasActifs(rang).filter(x => !p.cadenasVus.includes(x.id));
      if (b.puzzleId) {
        const demande = CADENAS_BANQUE.find(x => x.id === String(b.puzzleId));
        if (!demande || cadenasDesactives.has(demande.id) || demande.niveau !== rang)
          return json(res, 409, { erreur: "Ce puzzle n’est pas disponible pour cette manche (désactivé ou mauvais niveau)." });
        if (p.cadenasVus.includes(demande.id))
          return json(res, 409, { erreur: "Ce puzzle a déjà été joué dans cette partie." });
        pool = [demande];
      }
      if (!pool.length)
        return json(res, 409, { erreur: "Plus de puzzles du cadenas actifs pour ce niveau : réactivez-en dans l’espace administrateur." });
      const puzzle = pool[crypto.randomInt(pool.length)];
      p.cadenasVus.push(puzzle.id);
      p.mancheEnCours = {
        type: "cadenas", niv: rang, puzzleId: puzzle.id,
        longueur: puzzle.sol.length,
        indices: puzzle.clues.map(([essai, bien, mal]) => ({ essai, bien, mal })),
        solution: puzzle.sol, explication: puzzle.explication,
        question: "🔐 Le Code du cadenas (" + NIVEAUX[rang] + ") — quel est le code du cadenas ? " +
          puzzle.sol.length + " chiffres, tous différents. Déduisez-le à partir des essais-indices, " +
          "entrez votre code sur votre téléphone et validez : une seule validation définitive !",
        duree: [180, 240, 300][rang],
        debut: Date.now(), reponses: {}, close: false,
      };
    } else if (devinettes) {
      // Devinettes : le serveur tire lui-même une question APPROUVÉE du
      // niveau du tiers en cours, sans répétition dans la partie, et
      // mélange les 4 choix en gardant la bonne réponse associée. Une
      // question en attente ou refusée ne peut jamais sortir, même si
      // l'animateur envoie son identifiant ou son texte.
      const nivAttendu = niveauDevinettes(rang, totalManchesPartie(p));
      if (b.niv != null && b.niv !== nivAttendu)
        return json(res, 409, { erreur: "Devinettes : cette question doit être " +
          NIVEAUX[nivAttendu] + " (premier tiers Facile, deuxième Intermédiaire, dernier Expert)." });
      p.devinettesVues = Array.isArray(p.devinettesVues) ? p.devinettesVues : [];
      let pool = devinettesApprouvees().filter(x =>
        x.n === nivAttendu && !p.devinettesVues.includes(x.id));
      if (!pool.length) pool = devinettesApprouvees().filter(x =>
        !p.devinettesVues.includes(x.id));
      if (b.devinetteId) {
        const demandee = banqueDevinettes.find(x => x.id === String(b.devinetteId));
        if (!demandee || demandee.etat !== "approuvee")
          return json(res, 409, { erreur: "Cette devinette n’est pas approuvée par l’administrateur : elle ne peut pas être jouée." });
        if (p.devinettesVues.includes(demandee.id))
          return json(res, 409, { erreur: "Cette devinette a déjà été posée dans cette partie." });
        pool = [demandee];
      }
      if (!pool.length)
        return json(res, 409, { erreur: "Plus de devinettes approuvées disponibles : terminez la partie, ou approuvez des questions dans l’espace administrateur." });
      const d = pool[crypto.randomInt(pool.length)];
      p.devinettesVues.push(d.id);
      const ordre = melange([0, 1, 2, 3]);
      p.mancheEnCours = {
        type: "choix", niv: nivAttendu, devinetteId: d.id,
        question: "❓ " + (d.titre ? d.titre + "\n" : "") + d.q,
        options: ordre.map(i => d.o[i]),
        bonne: ordre.indexOf(d.bonne),
        explication: d.explication || "",
        duree: Math.min(120, Math.max(5, parseInt(b.duree) || 20)),
        debut: Date.now(), reponses: {}, close: false,
      };
    } else if (b.type === "choix" && Array.isArray(b.options) && b.options.length >= 2 && b.bonne != null) {
      const nivAttendu = devinettes ? niveauDevinettes(rang, totalManchesPartie(p)) : rang;
      if ((jeu3 || devinettes) && b.niv != null && b.niv !== nivAttendu)
        return json(res, 409, { erreur: devinettes
          ? "Devinettes : cette question doit être " + NIVEAUX[nivAttendu] +
            " (premier tiers Facile, deuxième Intermédiaire, dernier Expert)."
          : "Progression de " + p.jeu + " : cette manche doit être " + NIVEAUX[rang] + "." });
      p.mancheEnCours = {
        type: "choix", niv: (jeu3 || devinettes) ? nivAttendu : (b.niv || 0),
        question: String(b.question || "").slice(0, 300),
        options: b.options.slice(0, 6).map(o => String(o).slice(0, 120)),
        bonne: Math.max(0, Math.min(b.options.length - 1, parseInt(b.bonne) || 0)),
        duree: Math.min(120, Math.max(5, parseInt(b.duree) || 20)),
        debut: Date.now(), reponses: {}, close: false,
      };
    } else return json(res, 400, { erreur: "Manche invalide" });
    // Compte à rebours synchronisé (demande de Jean) : la manche part
    // 3 secondes après le lancement, à la même heure du serveur pour la
    // télévision et tous les téléphones. Le début officiel (scores,
    // minuteurs) est ce départ ; aucune réponse avant le GO.
    p.mancheEnCours.departA = Date.now() + 3000;
    p.mancheEnCours.debut = p.mancheEnCours.departA;
    // Épreuve Mémoire : l'image s'arrête automatiquement après le temps
    // de mémorisation du niveau (Facile 15 s, Intermédiaire 12 s, Expert 10 s),
    // compté à partir du GO.
    if (p.mancheEnCours.type === "lynx" && p.mancheEnCours.phase === "voir") {
      const mc = p.mancheEnCours;
      setTimeout(() => {
        if (p.mancheEnCours === mc && mc.phase === "voir" && !mc.close) {
          mc.phase = "jeu"; mc.debut = Date.now();
          programmerClotureLynx(p, mc);
          sauvegarder(); diffuser(p.code);
        }
      }, mc.vue * 1000 + Math.max(0, mc.departA - Date.now()));
    } else if (p.mancheEnCours.type === "lynx") {
      programmerClotureLynx(p, p.mancheEnCours);
    } else if (p.mancheEnCours.type === "trait") {
      programmerClotureTrait(p, p.mancheEnCours);
    } else if ((devinettes && p.mancheEnCours.type === "choix") ||
        p.mancheEnCours.type === "cadenas") {
      // Fin du temps de réponse : clôture automatique, puis correction
      // et explication s'affichent (jamais avant).
      const mc = p.mancheEnCours;
      setTimeout(() => {
        if (p.mancheEnCours === mc && !mc.close) {
          cloreManche(p); sauvegarder(); diffuser(p.code);
        }
      }, Math.max(0, mc.debut + mc.duree * 1000 + 1000 - Date.now()));
    }
    // 13 Boules : aucune clôture automatique, l'animateur décide de la fin.
    if (jeu3 || jeuAnimateurDecide(p.jeu)) {
      p.lancements = rang + 1; p.partieTerminee = false;
      if (jeu3) p.manches = 3;
      if (p.jeu === JEU_BOULES) p.manches = 1;
      synchroniserTrait(p);
      p.manche = rang + 1;
    } else {
      p.manche = Math.min(p.manches, p.manche + 1) || 1;
      if (p.manche === 0) p.manche = 1;
    }
    p.etat = "en-cours";
    p.inscriptionOuverte = false; // lancer une manche ferme l'inscription
    sauvegarder(); diffuser(p.code);
    return json(res, 200, vuePublique(p));
  }

  if (sous === "/reponse" && req.method === "POST") {
    const b = await corps(req);
    const mc = p.mancheEnCours;
    if (!mc || mc.close) return json(res, 409, { erreur: "Aucune manche en cours." });
    if (mc.departA && Date.now() < mc.departA)
      return json(res, 409, { erreur: "Attendez la fin du compte à rebours (3-2-1-GO) !" });
    const part = p.participants.find(x => x.id === b.participant);
    if (!part) return json(res, 404, { erreur: "Participant introuvable." });
    // Maillon faible : temps de la dernière action de la manche (GO ->
    // réponse/validation), plafonné à la durée de la manche.
    mc.tempsAction = mc.tempsAction || {};
    if (!(mc.type === "trait" && b.valeur === "erreur"))
      mc.tempsAction[part.id] = Math.round(Math.min(mc.duree || 0,
        Math.max(0, (Date.now() - mc.debut) / 1000)) * 10) / 10;
    if (mc.type === "correspondant") {
      const v = b.valeur;
      if (mc.phase === "question") {
        if (mc.saisies[part.id]) return json(res, 409, { erreur: "Réponse déjà envoyée." });
        mc.saisies[part.id] = { couleur: v, temps: Date.now() - mc.debut };
        if (Object.keys(mc.saisies).length >= p.participants.length) corrAvancer(p, mc);
      } else if (part.id === mc.gt) {
        let paris;
        try { paris = JSON.parse(v); } catch { return json(res, 400, { erreur: "Paris invalides." }); }
        const plats = Array.isArray(paris) ? paris.flat() : [];
        const nbParis = Math.min(3, Math.floor((p.participants.length - 1) / 2));
        if (!Array.isArray(paris) || paris.length !== nbParis || new Set(plats).size !== nbParis * 2 ||
            plats.some(id => id === mc.gt || !p.participants.some(x => x.id === id)))
          return json(res, 400, { erreur: "Choisissez des personnes différentes pour chaque paire." });
        mc.paris = paris;
      } else if (mc.phase === "indice") {
        if (mc.saisies[part.id] != null) return json(res, 409, { erreur: "Indice déjà envoyé." });
        const t = String(v || "").trim();
        const interdit = /\d|idiot|stupide|moche|gros|con\b|merde/i.test(t) ||
          p.participants.some(x => t.toLowerCase().includes(x.prenom.toLowerCase()));
        if (!t || interdit) return json(res, 400, { erreur: "Indice refusé : ni nom, ni numéro, ni insulte." });
        mc.saisies[part.id] = t.slice(0, 60);
        const attendus = p.participants.length - (mc.gt ? 1 : 0);
        if (Object.keys(mc.saisies).length >= attendus) corrAvancer(p, mc);
      } else if (mc.phase === "verrouillage") {
        if (mc.saisies[part.id] != null) return json(res, 409, { erreur: "Choix déjà envoyé." });
        if (v && v !== "attendre") {
          if (mc.verrous[part.id]) return json(res, 409, { erreur: "Votre choix est déjà verrouillé." });
          if (v === part.id || v === mc.gt || !p.participants.some(x => x.id === v))
            return json(res, 400, { erreur: "Choix invalide." });
          mc.verrous[part.id] = { choix: v, tour: mc.tour };
        } else if (mc.tour >= 5 && !mc.verrous[part.id]) {
          return json(res, 400, { erreur: "Dernier tour : verrouillez votre choix." });
        }
        mc.saisies[part.id] = v || "attendre";
        const attendus = p.participants.length - (mc.gt ? 1 : 0);
        if (Object.keys(mc.saisies).length >= attendus) corrAvancer(p, mc);
      }
      marquerFinPartie(p);
      sauvegarder(); diffuser(p.code);
      return json(res, 200, { recue: true, close: mc.close, phase: mc.phase });
    }
    if (mc.type === "espion") {
      if (mc.saisies[part.id] != null) return json(res, 409, { erreur: "Réponse déjà envoyée." });
      const v = b.valeur;
      if (mc.phase === "indice") {
        if (!net(v)) return json(res, 400, { erreur: "Donnez un indice." });
        if (!mc.espions.includes(part.id) && net(v).includes(net(mc.mot)))
          return json(res, 400, { erreur: "Votre indice contient le mot secret !" });
      } else if (mc.phase === "chance") {
        if (part.id !== mc.pris) return json(res, 403, { erreur: "Seul l’espion démasqué peut deviner." });
        if (!net(v)) return json(res, 400, { erreur: "Proposez un mot." });
      } else if (mc.phase === "libre" || mc.phase === "vote") {
        if (v && !p.participants.some(x => x.id === v)) return json(res, 400, { erreur: "Choix invalide." });
        if (mc.phase === "vote" && !v) return json(res, 400, { erreur: "Votez pour quelqu’un." });
      }
      mc.saisies[part.id] = v;
      const attendus = mc.phase === "chance" ? 1 : p.participants.length;
      if (Object.keys(mc.saisies).length >= attendus) avancerEspion(p);
      marquerFinPartie(p);
      sauvegarder(); diffuser(p.code);
      return json(res, 200, { recue: true, close: mc.close, phase: mc.phase });
    }
    if (mc.type === "trait" && b.valeur === "erreur") {
      mc.essais[part.id] = (mc.essais[part.id] || 0) + 1;
      sauvegarder();
      return json(res, 200, { recue: true, essais: mc.essais[part.id] });
    }
    if (mc.reponses[part.id]) return json(res, 409, { erreur: "Réponse déjà envoyée." });
    const ecoule = (Date.now() - mc.debut) / 1000;
    // Abandonner reste toujours possible, même après le temps écoulé :
    // 0 point, manche terminée pour ce participant, jamais un refus muet.
    const abandonTrait = mc.type === "trait" && b.valeur === "abandon";
    if (!abandonTrait && ecoule > mc.duree + 2) return json(res, 409, { erreur: "Temps écoulé (" + mc.duree + " secondes) : la manche se clôt et les résultats s’affichent." });
    let gains = 0;
    if (mc.type === "boules") {
      // Nouvelles règles de Jean (2027-01-01) : bonne boule = elle reste
      // face visible ; mauvaise boule = son numéro se montre à peine une
      // seconde (côté téléphone), puis TOUTES les boules retournent face
      // cachée et on recommence à zéro, MÊME disposition (mémoire). Le jeu
      // continue jusqu'à la réussite 1->13 ou la fin décidée par
      // l'animateur. Participant arrivé/reconnecté après le lancement :
      // sa propre disposition, pour pouvoir réellement jouer.
      if (!mc.etats[part.id]) {
        const mel = a => a.map(x => [Math.random(), x]).sort((x, y) => x[0] - y[0]).map(x => x[1]);
        mc.dispositions[part.id] = [1, ...mel([2,3,4,5,6,7,8,9,10,11,12,13])];
        mc.etats[part.id] = { trouves: 0, meilleur: 0, erreurs: 0, fini: false,
          reussi: false, temps: null, retournees: {} };
      }
      const e = mc.etats[part.id], dispo = mc.dispositions[part.id];
      if (e.reussi) return json(res, 409, { erreur: "Vous avez déjà réussi les 13 boules ! En attente de la fin du jeu par l’animateur." });
      const pos = parseInt(String(b.valeur).replace("flip:", ""), 10);
      if (!(pos >= 0 && pos < 13)) return json(res, 400, { erreur: "Position invalide." });
      e.retournees = e.retournees || {};
      if (e.retournees[pos] != null) {
        // Retoucher une boule déjà retournée (re-rendu, rechargement,
        // double toucher) ne fait jamais recommencer.
        return json(res, 200, { numero: e.retournees[pos], ok: true, deja: true,
          trouves: e.trouves, meilleur: e.meilleur, erreurs: e.erreurs,
          fini: e.fini, reussi: e.reussi, close: mc.close });
      }
      const numero = dispo[pos], attendu = e.trouves + 1, ok = numero === attendu;
      if (ok) {
        e.retournees[pos] = numero;
        e.trouves++;
        e.meilleur = Math.max(e.meilleur || 0, e.trouves);
        if (e.trouves === 13) {
          e.fini = true; e.reussi = true;
          e.temps = Math.round(Math.max(0, (Date.now() - mc.debut) / 1000) * 10) / 10;
          // Barème proposé (à valider par Jean) : réussite = 200 pts de
          // base + bonus rapidité jusqu'à 100 (décroît sur 10 minutes)
          // + bonus précision jusqu'à 50 (-10 par erreur/recommencement).
          gains = 200 + Math.max(0, 100 - Math.floor(e.temps / 6)) +
            Math.max(0, 50 - 10 * (e.erreurs || 0));
          mc.reponses[part.id] = { valeur: "13/13", gains, ecoule: e.temps };
          // Tous les participants ont réussi : clôture automatique.
          if (p.participants.length &&
              p.participants.every(x => mc.etats[x.id] && mc.etats[x.id].reussi))
            cloreManche(p);
        }
      } else {
        e.erreurs = (e.erreurs || 0) + 1;
        e.meilleur = Math.max(e.meilleur || 0, e.trouves);
        e.trouves = 0;
        e.retournees = {}; // tout face cachée, on recommence à zéro
      }
      marquerFinPartie(p);
      sauvegarder(); diffuser(p.code);
      return json(res, 200, { numero, ok, attendu, recommence: !ok,
        trouves: e.trouves, meilleur: e.meilleur, erreurs: e.erreurs,
        fini: e.fini, reussi: e.reussi, close: mc.close, temps: e.temps,
        gains: mc.reponses[part.id] ? mc.reponses[part.id].gains : null });
    }
    if (mc.type === "cadenas") {
      // Une seule validation définitive. Code exact : points du niveau
      // (100/150/200) + bonus rapidité jusqu'à 50. Code faux : 20
      // points par chiffre bien placé. Le serveur vérifie tout.
      const code = String(b.valeur || "").trim();
      if (!new RegExp("^\\d{" + mc.longueur + "}$").test(code) ||
          new Set(code).size !== mc.longueur)
        return json(res, 400, { erreur: "Entrez un code de " + mc.longueur +
          " chiffres, tous différents." });
      const bienPlaces = [...code].filter((d, i) => d === mc.solution[i]).length;
      gains = code === mc.solution
        ? [100, 150, 200][mc.niv] +
          Math.round(50 * Math.max(0, 1 - ecoule / mc.duree))
        : bienPlaces * 20;
      mc.reponses[part.id] = { valeur: code, gains,
        ecoule: Math.round(ecoule * 10) / 10 };
      if (p.participants.length &&
          Object.keys(mc.reponses).length >= p.participants.length)
        cloreManche(p);
      sauvegarder(); diffuser(p.code);
      return json(res, 200, { recue: true, close: mc.close });
    }
    if (mc.type === "son") {
      gains = b.valeur === mc.bonne ? [50, 75, 100][mc.defi.niv] : 0;
      mc.reponses[part.id] = { valeur: String(b.valeur || ""), gains,
        ecoule: Math.round(ecoule * 10) / 10 };
      if (p.participants.length && Object.keys(mc.reponses).length >= p.participants.length) cloreManche(p);
      sauvegarder(); diffuser(p.code);
      return json(res, 200, { recue: true, close: mc.close });
    }
    if (mc.type === "formes") {
      let d = {};
      try { d = JSON.parse(b.valeur); } catch { d = {}; }
      const ps = Array.isArray(d.ps) ? d.ps : [];
      const valide = d.valide && ps.length === mc.figure.pieces.length &&
        ps.every(q => [q.x, q.y, q.r].every(Number.isFinite));
      gains = valide ? formesScore(mc.figure, ps, mc.duree - ecoule) : 0;
      mc.reponses[part.id] = { valeur: valide ? "valide" : "temps", gains,
        ecoule: Math.round(ecoule * 10) / 10 };
      if (p.participants.length && Object.keys(mc.reponses).length >= p.participants.length) cloreManche(p);
      sauvegarder(); diffuser(p.code);
      return json(res, 200, { recue: true, close: mc.close });
    }
    if (mc.type === "anneaux") {
      let d = {};
      try { d = JSON.parse(b.valeur); } catch { d = { fini: b.valeur === "fini" }; }
      const coups = Math.max(0, Math.min(999, parseInt(d.coups) || 0));
      const aides = Math.max(0, Math.min(99, parseInt(d.aides) || 0));
      gains = d.fini ? Math.max(10, 100 * ((mc.niv || 0) + 1) +
        Math.round(50 * Math.max(0, 1 - ecoule / mc.duree)) -
        Math.min(30, coups) - 20 * aides) : 0;
      mc.reponses[part.id] = { valeur: d.fini ? "fini" : "abandon", gains, ecoule: Math.round(ecoule * 10) / 10 };
      if (p.participants.length && Object.keys(mc.reponses).length >= p.participants.length) cloreManche(p);
      sauvegarder(); diffuser(p.code);
      return json(res, 200, { recue: true, close: mc.close });
    }
    if (mc.type === "trait") {
      const cle = (a, b) => a < b ? a + "-" + b : b + "-" + a;
      const c = String(b.valeur).split(",").map(Number);
      const E = mc.figure.E;
      const ok = b.valeur !== "abandon" && c.length === E.length + 1 &&
        new Set(c.slice(1).map((x, i) => cle(c[i], x))).size === E.length &&
        c.slice(1).every((x, i) => E.includes(cle(c[i], x)));
      if (b.valeur !== "abandon" && !ok) return json(res, 400, { erreur: "Tracé invalide." });
      gains = ok ? 100 * ((mc.figure.niv || 0) + 1) +
        Math.round(50 * Math.max(0, 1 - ecoule / mc.duree)) -
        10 * Math.min(3, mc.essais[part.id] || 0) : 0;
      mc.reponses[part.id] = { valeur: b.valeur, gains, ecoule: Math.round(ecoule * 10) / 10 };
      if (p.participants.length && Object.keys(mc.reponses).length >= p.participants.length) cloreManche(p);
      sauvegarder(); diffuser(p.code);
      return json(res, 200, { recue: true, close: mc.close, points: gains,
        abandon: b.valeur === "abandon" });
    }
    if (mc.type === "lynx") {
      if (mc.phase === "voir") return json(res, 409, { erreur: "Mémorisez d’abord l’image." });
      const choix = [...new Set(String(b.valeur).split(",").filter(x => x !== ""))];
      const ok = choix.filter(x => mc.sol.includes(x)).length;
      mc.ordre.push(part.id);
      if (mc.epreuve === 0) {
        const rang = mc.ordre.filter(id => mc.reponses[id] && mc.reponses[id].complet).length;
        gains = ok * 20 + (ok === mc.sol.length ? Math.max(0, 20 - 2 * rang) : 0);
      } else gains = ok === mc.sol.length && choix.length === mc.sol.length ? 100 : 0;
      mc.reponses[part.id] = { valeur: b.valeur, gains, complet: ok === mc.sol.length, credite: true, ecoule: Math.round(ecoule * 10) / 10 };
      part.points += gains; // points visibles tout de suite au classement
      if (p.participants.length && Object.keys(mc.reponses).length >= p.participants.length) cloreManche(p);
      sauvegarder(); diffuser(p.code);
      // Retour immédiat au participant seulement : ses bonnes réponses (jaunes)
      // et ses points, dès la validation (règle de Jean).
      return json(res, 200, { recue: true, close: mc.close,
        bons: choix.filter(x => mc.sol.includes(x)), nbBons: ok,
        total: mc.sol.length, points: gains });
    }
    if (mc.type === "choix") {
      if (parseInt(b.valeur) === mc.bonne)
        gains = 100 + Math.round(50 * Math.max(0, 1 - ecoule / mc.duree));
    } else if (mc.type === "reflexe") {
      const pos = Math.max(0, Math.min(100, parseFloat(b.valeur) || 0));
      gains = Math.max(0, Math.round(1000 - Math.abs(pos - mc.cible) * 25));
    }
    mc.reponses[part.id] = { valeur: b.valeur, gains, ecoule: Math.round(ecoule * 10) / 10 };
    if (p.participants.length && Object.keys(mc.reponses).length >= p.participants.length) cloreManche(p);
    sauvegarder(); diffuser(p.code);
    return json(res, 200, { recue: true, close: mc.close });
  }

  if (sous === "/maillon-vote" && req.method === "POST") {
    const b = await corps(req);
    const m = p.maillon;
    if (!m || m.etat !== "vote")
      return json(res, 409, { erreur: "Le vote du maillon faible n’est pas ouvert." });
    const votant = p.participants.find(x => x.id === b.participant);
    if (!votant) return json(res, 404, { erreur: "Participant introuvable." });
    if (!m.candidats.some(c => c.id === b.candidat))
      return json(res, 400, { erreur: "Votez pour sauver un des candidats à égalité." });
    if (b.candidat === votant.id && m.candidats.length > 1)
      return json(res, 400, { erreur: "On ne se sauve pas soi-même : votez pour sauver un autre candidat, ou laissez le public décider !" });
    m.votes[votant.id] = b.candidat;
    sauvegarder(); diffuser(p.code);
    return json(res, 200, { recue: true, maillon: vueMaillon(p) });
  }

  if (sous === "/retirer" && req.method === "POST") {
    const b = await corps(req);
    p.participants = p.participants.filter(x => x.id !== b.participant);
    sauvegarder(); diffuser(p.code);
    return json(res, 200, vuePublique(p));
  }

  if (sous === "/prive" && req.method === "GET") {
    const id = new URL(req.url, "http://x").searchParams.get("participant");
    const mc = p.mancheEnCours;
    if (!mc || !p.participants.some(x => x.id === id))
      return json(res, 404, { erreur: "Aucune information privée." });
    if (mc.type === "correspondant") {
      if (id === mc.gt)
        return json(res, 200, { role: "temoin", texte: "👑 Vous êtes le Grand Témoin ! Pariez sur les paires : 50 points par paire juste." });
      return json(res, 200, { role: "joueur", recus: mc.recus[id] || [],
        verrou: mc.verrous[id] || null,
        texte: mc.phase === "question" ? "Répondez à la question : le plus lent deviendra Grand Témoin."
          : "Indices reçus de votre correspondant : " + ((mc.recus[id] || []).length
            ? (mc.recus[id]).map(x => "« " + x + " »").join(" · ") : "aucun pour l’instant") });
    }
    if (mc.type !== "espion")
      return json(res, 404, { erreur: "Aucune information privée." });
    const estEspion = mc.espions.includes(id);
    return json(res, 200, estEspion
      ? { role: "espion", texte: "🕵️ Tu es l’ESPION. Découvre le mot secret sans te faire démasquer ! Catégorie : " + mc.categorie }
      : { role: "agent", texte: "Tu es un AGENT. Ton mot secret : " + mc.mot + ". Ne le révèle pas directement !" });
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
  if (url === "/admin") {
    const u = utilisateurConnecte(req);
    if (!u || u.role !== "administrateur") {
      res.writeHead(403, { "Content-Type": "text/html; charset=utf-8" });
      res.end("<!doctype html><html lang=fr><meta charset=utf-8><title>THE ARENA — Accès refusé</title>" +
        "<body style='font-family:system-ui;background:#10153a;color:#eef0ff;text-align:center;padding:12vh 20px'>" +
        "<div style='font-size:3rem'>🏟️</div><h1>THE ARENA</h1>" +
        "<p>Cet espace est privé et réservé au propriétaire de THE ARENA.</p>" +
        "<p><a style='color:#f4c65d' href='/compte'>Se connecter à mon compte</a> · " +
        "<a style='color:#f4c65d' href='/'>Retour à l’accueil</a></p></body></html>");
      return;
    }
  }
  const ESPACES = ["/", "/admin", "/animateur", "/tv", "/jouer", "/participant", "/compte"];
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

// Démarrage : charger l'état durable (Postgres si DATABASE_URL) AVANT
// d'écouter, pour ne jamais répondre avec un état vide, puis amorcer le
// compte propriétaire depuis les variables d'environnement.
(async () => {
  await chargerEtatDurable();
  amorcerProprietaire();
  serveur.listen(PORT, () => {
    console.log("THE ARENA est en ligne : http://localhost:" + PORT);
  });
})();
