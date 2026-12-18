# Projet 3 – Réservation de salles et d'équipements (PWA)

KITOKO Joris — LPGL3, ESGAE — Cours de développement mobile et multiplateforme 2026-2027

PWA installable et 100 % hors ligne. Base **SQLite (sql.js, WebAssembly)** stockée dans IndexedDB.

## Lancer en local
    python3 -m http.server 8000      # puis http://localhost:8000
    npm install && npm test          # 22 tests node:test

## Intégrer à JcHub (Vercel)
Copier tout le dossier (sans `node_modules/`) dans le dossier statique du site :
- site statique / Vite / Next : `public/reservation/`  → https://jchub.dev/reservation/
- ajouter un lien `<a href="/reservation/">Réservation de salles</a>` dans le hub.
Tous les chemins sont relatifs : l'app fonctionne dans n'importe quel sous-dossier.
Si `vercel.json` contient une règle de réécriture « tout vers index.html », l'exclure pour `/reservation/(.*)`.
Alternative demandée par le cours : GitHub Pages (mêmes fichiers, HTTPS automatique).

## Exigences du cahier des charges
| Exigence | Où |
|---|---|
| Manifest (192/512, maskable, standalone, couleurs) | `manifest.webmanifest`, `icons/` |
| Service worker (pré-cache, hors ligne, mises à jour) | `sw.js` (bannière « Mettre à jour », pas de skipWaiting forcé) |
| SQLite avec sql.js | `js/db.js`, `vendor/` |
| Migration v1 → v2 démontrée | `migrate()` ; bouton « Démonstration » (onglet Données) ; test |
| Export / import | JSON, CSV, .sqlite (onglet Données) ; import transactionnel |
| Sécurité | aucun `innerHTML` (`js/dom.js`), requêtes SQL paramétrées, CSP, CSV neutralisé |
| Tests | `tests/regles.test.js` |
| Contraintes en SQL | CHECK, FOREIGN KEY, UNIQUE, triggers (conflit salle/équipement, capacité, délégué TP, 4 h/semaine) |

## Cas de test imposé (vérifié)
- TP1 lundi 08:00–10:00 existante ; 09:30–11:00 → refusée ; 10:00–12:00 → acceptée
- 18 h réservées sur 5 × 12 h → 30 %
