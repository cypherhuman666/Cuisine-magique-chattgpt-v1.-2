# Cuisine Magique

Première version (**tranche 1, version web**) du [dossier de conception v2.1](#référence) : une application web installable, **locale, hors ligne et sans compte**, pour gérer son stock, ses recettes et cuisiner pas à pas.

## Ce que fait cette version

| Module | Contenu |
|---|---|
| **Inventaire** (M03, M04) | **Photo de zone** : la photo est liée à un emplacement hiérarchique. Pipeline prévu pour deux modèles locaux séquentiels (Vision/OCR puis analyse), avec stub web de test ; aucune photo n’est envoyée à une API. La PWA ne contient pas encore le runtime natif ni les poids des modèles : l’exécution réelle nécessite l’adaptateur de la future coque native. Revue et validation humaines obligatoires (RG-20). Réconciliation par zone sans addition en double ; les produits absents sont seulement signalés. **Scanner un code-barres** : lecture locale caméra/photo/saisie ; recherche externe désactivée. Lots, mouvements append-only, comptage physique, solde calculé. |
| **Recettes** (M05) | Brouillons, **versions figées** (immuables, avec empreinte SHA-256), **variantes**, sources, mise à l'échelle des portions, alertes d'allergènes selon les restrictions du foyer. |
| **Cuisiner** (M06) | Pas-à-pas en gros caractères, minuteurs multiples avec alarme, écran maintenu allumé, reprise de session. La consommation du stock est **proposée puis validée** par vous, lot par lot (premier périmé, premier sorti). |
| **Profil / foyer** (M01, M17) | Foyer, membres, restrictions (une préférence n'est jamais une allergie), sauvegarde et restauration par fichier, état du stockage, anonymisation, thème sombre/clair, taille de texte. |

Règles du dossier appliquées : l'IA locale propose, le code déterministe et l'utilisateur décident ; absence d'information sur un allergène = « inconnu », jamais « absent » ; l'historique n'est jamais supprimé (compensation, archivage, anonymisation).

## Lancer en local

Prérequis : Node.js 22.5 ou plus.

```bash
npm install
npm run vendor     # copie SQLite WebAssembly dans vendor/ (fonctionnement 100 % hors ligne)
npm start          # http://localhost:8080
```

`npm run vendor` copie SQLite WebAssembly dans `vendor/`. Le moteur navigateur ne contacte aucun CDN : cette étape est obligatoire avant le premier lancement ou la construction de la PWA.

## Tests

```bash
npm test           # 33 tests : règles, migration SQL et parcours complet sur SQLite
npm run test:e2e   # parcours de l'interface dans Chromium (nécessite : npx playwright install chromium)
```

- `tests/rules.test.mjs` : conversions, checksum, allergènes, décision de réconciliation et séquence de chargement/déchargement des deux slots IA via stub.
- `tests/flow.test.mjs` : migrations 001 à 005, SQLite réel via `node:sqlite`, hiérarchie des zones, scan répété sans addition, comptage T-03, absence non destructive et refus RG-20.
- **Les 36 tests SQL du dossier** (annexe B, `run_tests.py`) ne sont pas recopiés ici, car le PDF les tronque à l'impression. Déposez le fichier joint au PDF dans `tests/run_tests.py` : il attend le dossier `migrations/` à la racine, comme ici, et la CI le lance automatiquement s'il est présent.

## Publier sur GitHub Pages

1. Créez un dépôt GitHub vide, puis :
   ```bash
   git init -b main
   git add .
   git commit -m "Cuisine Magique : tranche 1, version web"
   git remote add origin https://github.com/<votre-compte>/cuisine-magique.git
   git push -u origin main
   ```
2. Dans **Settings → Pages → Build and deployment**, choisissez impérativement **Source : GitHub Actions** (et non « Deploy from a branch »).
3. Envoyez le projet sur la branche `main`. Le workflow `.github/workflows/pages.yml` installe `sql.js`, génère `vendor/sql-wasm.js` et `vendor/sql-wasm.wasm`, vérifie les tests, construit `dist/`, puis publie le site. Le build est maintenant interrompu explicitement si l’un des deux fichiers manque : une version incomplète ne doit plus être publiée.
4. Attendez la réussite du workflow **Tests et publication GitHub Pages** dans l’onglet **Actions**. Ouvrez ensuite l’adresse HTTPS du site.
5. Sur le téléphone, rechargez le site. Si l’ancienne erreur reste affichée, fermez l’onglet, rouvrez le site et actualisez les données du site dans Chromium (Paramètres du site → Stockage → Effacer les données du site), uniquement après vous être assuré que vos données locales sont sauvegardées. Puis « Ajouter à l’écran d’accueil » si nécessaire.

Tous les chemins sont relatifs : l'application fonctionne sous `https://<compte>.github.io/<dépôt>/`.

## Construire l’APK Android

Le workflow `.github/workflows/android.yml` compile la PWA dans une coque Android Capacitor et publie l’APK de débogage comme artefact **cuisine-magique-debug-apk** dans l’exécution du workflow (onglet **Actions**). Il se lance sur les pull requests, les pushes sur `main` et manuellement.

Cet APK embarque l’application web dans une WebView ; il ne constitue pas encore la coque native avec SQLCipher ni le runtime IA décrit dans les limites ci-dessous.

## Architecture

```
index.html, css/, manifest.webmanifest, sw.js   coque installable, service worker (hors ligne)
migrations/001…004.sql                           MPD initial, strictement inchangé
migrations/005_photo_zones_ia_locale.sql          zone photo et métadonnées OCR
js/db.js            accès base indépendant du moteur : pragmas vérifiés, migrations, transactions BEGIN IMMEDIATE
js/moteur-sqljs.js  adaptateur navigateur (SQLite WebAssembly) — futur adaptateur natif SQLCipher à côté
js/persistance.js   sérialisation IndexedDB après chaque transaction, stockage persistant
js/rules.js         règles déterministes (unités, portions, checksum) sans dépendance
js/data.js          transactions T-01 à T-11 du dossier et requêtes
js/ia-adaptateur.js pipeline local séquentiel IA Vision puis IA Analyse ; runtime natif injecté
js/ia-photo.js      compatibilité de validation JSON, sans réseau ni API
js/vue-*.js         écrans ; js/app.js routage et événements
data/ingredients-base.json   ingrédients courants (insérés au premier lancement, pas une migration)
```

Le moteur est une interface `{exec, run, all, export}` : les tests Node utilisent `node:sqlite`, le navigateur utilise `sql.js`, la coque native utilisera SQLCipher sans toucher au reste (dossier §1.9).

## Limites connues de cette version (à lire)

Ce qui est **vérifié** : la logique SQL et la couche domaine sur SQLite standard (Node), et l'interface complète dans Chromium de bureau.

Ce qui **ne l'est pas encore** :

- SQLite WebAssembly (`sql.js`) sur **Android et iOS réels** : l'interface a été testée avec une vraie base SQLite relayée par Node, pas avec le binaire WebAssembly. À mesurer (tranche 0).
- **Persistance du stockage web, surtout sur iPhone** : un site non installé peut voir ses données purgées par le système. La base est enregistrée dans IndexedDB après chaque transaction, mais **la sauvegarde par fichier (Profil) est le vrai filet de sécurité** ; un bandeau la rappelle au bout de 14 jours.
- **Chiffrement au repos : aucun** en version web. SQLCipher arrive avec la coque native (tranche 1b).
- **Voix mains libres** : non implémentée dans cette version (dépend des navigateurs, à valider appareil par appareil).
- Tests de coupure brutale (arrêt forcé pendant T-01, T-05, T-09), performances sur gros historiques, accessibilité complète (WCAG AA à auditer).
- **Scan de code-barres** : la lecture par la caméra (API `BarcodeDetector`, Chrome Android) n'a pas pu être testée sur un vrai téléphone par mes soins ; la saisie du numéro, la proposition, la confirmation et le refus sont testés. La recherche externe Open Food Facts est désactivée. Les allergènes d'un produit scanné restent « inconnus » (rien n'est repris d'une base externe).
- **Photo de placard** : règles, pipeline séquentiel et stub testés ; pas d'inférence réelle sur MiniCPM-V/Gemma dans la PWA actuelle. La future coque native doit fournir `globalThis.CuisineMagiqueLocalAI` avec `load`, `unload`, `runVision`, `runAnalysis`, `install`, `activate`, `uninstall`, `isInstalled` et `isActive`. Aucun poids de modèle n'est inclus dans cette archive. Les modèles configurés par défaut sont MiniCPM-V 4.7 1B et Gemma 4 E4B ; des liens directs vers les GGUF et des liens de secours vers leurs dépôts officiels (avec plusieurs quantifications) sont disponibles depuis Profil. Le téléchargement (modèle et projecteur `mmproj`) est manuel et ne remplace pas l'installation par un runtime natif compatible.
- **Moteur SQLite WebAssembly** : le fichier `vendor/` est généré localement par `npm run vendor` après `npm install`. Aucun CDN n'est utilisé à l'exécution.
- Pas d'IA locale, de laboratoire d'amélioration, de studio, de synchronisation ni de communauté : suite de la tranche 2 et tranches 3 à 5.

Les écarts entre le visuel et le dossier suivent le chapitre 8 : onglets des tranches non livrées masqués, bandeau des restrictions, indicateur hors ligne/sauvegarde, thème clair.

## Licence

Aucune licence n'est déclarée : par défaut, tous droits réservés. Ajoutez un fichier `LICENSE` si vous souhaitez en choisir une.

## Référence

Dossier de conception v2.1 (15 décembre 2026) : en cas de contradiction, le dossier et ses migrations SQL priment.


## Capture d’inventaire : photo, mini-vidéo et direct

Depuis Inventaire → « Photographier mon placard », trois modes sont proposés après sélection de la zone :

- **Photo** : capture ou sélection d’images.
- **Mini-vidéo** : sélection/prise en charge par le navigateur d’un fichier vidéo ; extraction locale d’un maximum de 8 vues espacées, puis rejet des vues presque identiques. Le fichier vidéo source n’est pas enregistré dans la base et son URL temporaire est libérée après extraction.
- **Caméra en direct** : aperçu caméra via `getUserMedia` et capture manuelle d’images ; aucun modèle IA n’est exécuté en continu. L’accès caméra exige un contexte sécurisé (HTTPS ou localhost) et l’autorisation du navigateur.

Les vues extraites sont des images locales transmises au même pipeline d’inventaire. La sélection des images n’identifie pas les aliments : la reconnaissance dépend du runtime IA local branché à l’application. À ce stade, le contrat d’orchestration IA et son stub de test existent, mais les poids et le runtime natif des modèles ne sont pas inclus dans cette PWA ; l’analyse réelle sur Pixel nécessite encore cette intégration.

Tests des fonctions de sélection vidéo : `npm test` inclut `tests/capture-visuelle.test.mjs`.
