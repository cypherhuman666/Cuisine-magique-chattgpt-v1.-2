// Tests unitaires des règles déterministes (dossier §0.1 et §4.6). Lancer : npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { extraireArticles, construirePrompt } from '../js/ia-photo.js';
import { parseQuantite, versBase, depuisBase, convertirDimension, mettreALEchelle, formaterQuantite,
  canonique, contenuCanonique, checksum, trierLotsFEFO, alertesAllergenes,
  codeBarresValide, parseQuantiteProduit, proposerIngredient, libelleConfiance, deciderReconciliation } from '../js/rules.js';

const G = { facteur_base_num: 1000, facteur_base_den: 1 };
const KG = { facteur_base_num: 1000000, facteur_base_den: 1 };
const CAS = { facteur_base_num: 15000, facteur_base_den: 1 };
const PIECE = { facteur_base_num: 1000, facteur_base_den: 1 };

test('parseQuantite accepte virgule, point et fractions', () => {
  assert.equal(parseQuantite('1,5'), 1.5);
  assert.equal(parseQuantite('1.5'), 1.5);
  assert.equal(parseQuantite('1/2'), 0.5);
  assert.equal(parseQuantite('1 1/2'), 1.5);
  assert.equal(parseQuantite('0'), null);
  assert.equal(parseQuantite('-2'), null);
  assert.equal(parseQuantite('abc'), null);
  assert.equal(parseQuantite(''), null);
});

test('conversions d\'unités vers la base entière', () => {
  assert.equal(versBase(250, G), 250000);
  assert.equal(versBase(1.5, KG), 1500000);
  assert.equal(versBase(2, CAS), 30000);
  assert.equal(versBase(0.5, PIECE), 500);
  assert.equal(depuisBase(250000, G), 250);
});

test('masse <-> volume uniquement via la densité', () => {
  assert.throws(() => convertirDimension(1000, 'masse', 'volume', null), /densite/);
  assert.equal(convertirDimension(1_030_000, 'masse', 'volume', 1030), 1_000_000);
  assert.equal(convertirDimension(1_000_000, 'volume', 'masse', 1030), 1_030_000);
  assert.equal(convertirDimension(5, 'masse', 'masse', null), 5);
  assert.throws(() => convertirDimension(5, 'compte', 'masse', 1000));
});

test('mise à l\'échelle pour 1, 2, 4, 6 et 10 portions (référence 4)', () => {
  const q = 250000; // 250 g pour 4 portions
  assert.deepEqual([1, 2, 4, 6, 10].map((p) => mettreALEchelle(q, 4, p)), [62500, 125000, 250000, 375000, 625000]);
});

test('mise à l\'échelle : arrondi à la moitié supérieure, division entière', () => {
  assert.equal(mettreALEchelle(1, 4, 2), 1); // 0,5 -> 1
  assert.equal(mettreALEchelle(1, 4, 1), 0); // 0,25 -> 0
  assert.equal(mettreALEchelle(3, 4, 1), 1); // 0,75 -> 1
  assert.equal(mettreALEchelle(1000, 3, 10), 3333); // 3333,33 -> 3333
  assert.equal(mettreALEchelle(1000, 3, 5), 1667); // 1666,67 -> 1667
});

test('formatage des quantités', () => {
  assert.equal(formaterQuantite(500, 'masse'), '500 mg');
  assert.equal(formaterQuantite(250000, 'masse'), '250 g');
  assert.equal(formaterQuantite(1_500_000, 'masse'), '1,5 kg');
  assert.equal(formaterQuantite(250000, 'volume'), '250 ml');
  assert.equal(formaterQuantite(1000, 'compte'), '1 pièce');
  assert.equal(formaterQuantite(6000, 'compte'), '6 pièces');
});

test('JSON canonique : clés triées, sans espaces', () => {
  assert.equal(canonique({ b: 1, a: [2, { d: null, c: 'é' }] }), '{"a":[2,{"c":"é","d":null}],"b":1}');
});

const version = { nature: 'originale', portions_ref: 4, description: null };
const ingredients = [
  { rang: 2, ingredient_id: 'ing-lait', quantite_base: 500000, unite_saisie_id: 'unite-ml', preparation: null, facultatif: 0 },
  { rang: 1, ingredient_id: 'ing-farine', quantite_base: 250000, unite_saisie_id: 'unite-g', preparation: 'tamisée', facultatif: 0 },
];
const etapes = [{ rang: 1, instruction: 'Mélanger', duree_s: 60, temperature_c: null }];

test('checksum canonique : vecteur de référence commun aux plateformes', async () => {
  // Vecteur confirmé par une implémentation Python indépendante (json.dumps trié, sans espaces,
  // ensure_ascii=False). Il doit rester identique sous SQLCipher / coque native (dossier §7.2).
  const REFERENCE = '4166809baeb3f4555d94f0dfa02f9eed8d991ec6a1e037552cc00fcaa82a3745';
  const c = await checksum(contenuCanonique(version, ingredients, etapes));
  assert.equal(c, REFERENCE);
  assert.equal(c, await checksum(contenuCanonique(version, [...ingredients].reverse(), etapes)), "indépendant de l'ordre de lecture");
});

test('checksum : toute modification du contenu change l\'empreinte', async () => {
  const base = await checksum(contenuCanonique(version, ingredients, etapes));
  const autre = structuredClone(ingredients); autre[0].quantite_base = 500001;
  assert.notEqual(base, await checksum(contenuCanonique(version, autre, etapes)));
  assert.notEqual(base, await checksum(contenuCanonique({ ...version, portions_ref: 6 }, ingredients, etapes)));
  assert.notEqual(base, await checksum(contenuCanonique(version, ingredients, [{ ...etapes[0], duree_s: 61 }])));
});

test('lots triés par date limite proche, sans date en dernier', () => {
  const lots = [
    { id: 'a', date_limite: null, cree_le: '2026-01-01' },
    { id: 'b', date_limite: '2026-03-01', cree_le: '2026-01-02' },
    { id: 'c', date_limite: '2026-02-01', cree_le: '2026-01-03' },
  ];
  assert.deepEqual(trierLotsFEFO(lots).map((l) => l.id), ['c', 'b', 'a']);
});

test('allergènes : absence d\'information = inconnu, jamais absent', () => {
  const ings = [{ ingredient_id: 'i1', nom: 'farine' }, { ingredient_id: 'i2', nom: 'lait' }, { ingredient_id: 'i3', nom: 'sel' }];
  const restr = [{ allergene_id: 'alg-lait', libelle: 'Lait', gravite: 'allergie', membre: 'Léa' }];
  const statuts = new Map([['i2|alg-lait', 'present_confirme'], ['i3|alg-lait', 'absent_verifie']]);
  const a = alertesAllergenes(ings, restr, statuts);
  assert.equal(a.length, 1);
  assert.equal(a[0].niveau, 'danger');
  assert.deepEqual(a[0].presents, ['lait']);
  assert.deepEqual(a[0].inconnus, ['farine']);
  const b = alertesAllergenes(ings, restr, new Map());
  assert.equal(b[0].niveau, 'inconnu');
  assert.deepEqual(b[0].inconnus, ['farine', 'lait', 'sel']);
  const c = alertesAllergenes([ings[2]], restr, statuts);
  assert.deepEqual(c, []);
});

test('code-barres : chiffre de contrôle GS1 vérifié', () => {
  assert.equal(codeBarresValide('3017620422003'), true); // EAN-13
  assert.equal(codeBarresValide('5449000000996'), true);
  assert.equal(codeBarresValide('96385074'), true); // EAN-8
  assert.equal(codeBarresValide('3017620422004'), false, 'chiffre de contrôle faux');
  assert.equal(codeBarresValide('12345'), false, 'longueur invalide');
  assert.equal(codeBarresValide('30176204220a3'), false);
  assert.equal(codeBarresValide(''), false);
});

test('quantité d\'un produit : poids et volumes, lots multiples', () => {
  assert.deepEqual(parseQuantiteProduit('500 g'), { base: 500000, dimension: 'masse' });
  assert.deepEqual(parseQuantiteProduit('1,5 L'), { base: 1500000, dimension: 'volume' });
  assert.deepEqual(parseQuantiteProduit('75 cl'), { base: 750000, dimension: 'volume' });
  assert.deepEqual(parseQuantiteProduit('6 x 125 g'), { base: 750000, dimension: 'masse' });
  assert.deepEqual(parseQuantiteProduit('1 kg'), { base: 1000000, dimension: 'masse' });
  assert.equal(parseQuantiteProduit('un peu'), null);
  assert.equal(parseQuantiteProduit(null), null);
  assert.equal(parseQuantiteProduit('0 g'), null);
});

const catalogue = [
  { id: 'i-lait', nom_normalise: 'lait' }, { id: 'i-oeuf', nom_normalise: 'œuf' }, { id: 'i-farine', nom_normalise: 'farine' },
  { id: 'i-fromage', nom_normalise: 'fromage râpé' }, { id: 'i-tomate', nom_normalise: 'tomate' }, { id: 'i-concentre', nom_normalise: 'concentré de tomate' },
];

test('proposition d\'ingrédient : prudente, triée, jamais certaine', () => {
  const r = proposerIngredient('Lait demi-écrémé UHT', catalogue);
  assert.equal(r[0].ingredient_id, 'i-lait');
  assert.equal(r[0].confiance_pm, 800);
  assert.ok(r.every((x) => x.confiance_pm < 1000));
  assert.equal(proposerIngredient('Œufs bio x6', catalogue)[0].ingredient_id, 'i-oeuf');
  assert.equal(proposerIngredient('Farine de blé T55', catalogue)[0].ingredient_id, 'i-farine');
  assert.equal(proposerIngredient('Emmental râpé', catalogue)[0].ingredient_id, 'i-fromage');
  assert.equal(proposerIngredient('Concentré de tomate 140 g', catalogue)[0].ingredient_id, 'i-concentre', 'le plus précis gagne');
  assert.equal(proposerIngredient('LAIT', catalogue)[0].confiance_pm, 900);
  assert.deepEqual(proposerIngredient('Chocolat noir 70 %', catalogue), []);
  assert.deepEqual(proposerIngredient('', catalogue), []);
});

test('libellés de confiance', () => {
  assert.equal(libelleConfiance(1000), 'produit déjà confirmé');
  assert.equal(libelleConfiance(800), 'élevée');
  assert.equal(libelleConfiance(450), 'faible');
  assert.equal(libelleConfiance(0), 'aucune proposition');
});

test('réponse de l\'IA : lecture tolérante, validation, confiance plafonnée, doublons retirés', () => {
  const brut = '```json\n' + JSON.stringify({ articles: [
    { nom: 'Lait', ingredient_connu: 'lait', confiance: 100, quantite: { valeur: 2, unite: 'l' }, remarque: '' },
    { nom: 'lait', confiance: 50 },
    { nom: 'Riz', ingredient_connu: null, confiance: 'x', quantite: { valeur: -1, unite: 'g' } },
    { nom: 'Boîtes de maïs', confiance: 72.4, quantite: { valeur: 3, unite: 'piece' } },
    { nom: '', confiance: 90 }, 42, null,
    { nom: 'Mystère', confiance: 5000, quantite: { valeur: 5, unite: 'tonnes' } },
  ] }) + '\n```';
  const r = extraireArticles(brut);
  assert.deepEqual(r.map((a) => a.nom), ['Lait', 'Riz', 'Boîtes de maïs', 'Mystère']);
  assert.equal(r[0].confiance_pm, 950, 'jamais 100 %');
  assert.deepEqual(r[0].quantite, { valeur: 2, unite: 'l' });
  assert.equal(r[1].confiance_pm, 300, 'confiance illisible = faible');
  assert.equal(r[1].quantite, null, 'quantité négative ignorée');
  assert.equal(r[2].confiance_pm, 724);
  assert.equal(r[3].quantite, null, 'unité inconnue ignorée');
  assert.equal(r[3].confiance_pm, 950);
});

test('réponse de l\'IA : texte autour du JSON, liste nue, et refus des réponses illisibles', () => {
  assert.equal(extraireArticles('Voici : {"articles":[{"nom":"Sel","confiance":80}]} Bonne cuisine !')[0].nom, 'Sel');
  assert.equal(extraireArticles('[{"nom":"Sucre","confiance":60}]')[0].nom, 'Sucre');
  assert.deepEqual(extraireArticles('{"articles":[]}'), []);
  assert.throws(() => extraireArticles('Je ne peux pas aider.'), /illisible/);
  assert.throws(() => extraireArticles(''), /illisible/);
  assert.match(construirePrompt(['lait', 'farine']), /"lait","farine"/);
});


test('catalogue IA : profils, prérequis, modèles archivés et paramètres llama.cpp', async () => {
  const { AI_MODELS, AI_PROFILES, ARCHIVED_MODELS, paramsPourModele, delaiTestIA, definirDelaiTestIA } = await import('../js/ia-adaptateur.js');
  assert.deepEqual(AI_PROFILES.map(({ id }) => id), [
    'pixel-10-pro', 'samsung-snapdragon', 'android-standard', 'iphone-apple-silicon',
  ]);
  assert.equal(AI_PROFILES.filter(({ available }) => available).length, 3);
  assert.equal(AI_PROFILES.find(({ id }) => id === 'iphone-apple-silicon').available, false);
  assert.equal(AI_PROFILES.find(({ id }) => id === 'pixel-10-pro').modelId, AI_MODELS.qwen35_4b.id);
  assert.equal(AI_PROFILES.find(({ id }) => id === 'samsung-snapdragon').modelId, AI_MODELS.qwen35_4b.id);
  assert.equal(AI_PROFILES.find(({ id }) => id === 'android-standard').modelId, AI_MODELS.qwen35_2b.id);
  assert.ok(AI_MODELS.qwen35_4b.modelBytes + AI_MODELS.qwen35_4b.projectorBytes < 3.5e9);
  assert.ok(AI_MODELS.qwen35_2b.modelBytes + AI_MODELS.qwen35_2b.projectorBytes < 2e9);
  assert.equal(AI_MODELS.qwen35_4b.ramMinGb, 8);
  assert.equal(AI_MODELS.qwen35_2b.ramMinGb, 6);
  assert.deepEqual(paramsPourModele(AI_MODELS.qwen35_4b.id), { nCtx: 2048, nBatch: 256, nUbatch: 128 });
  assert.deepEqual(paramsPourModele(AI_MODELS.qwen35_2b.id), { nCtx: 1536, nBatch: 128, nUbatch: 128 });
  assert.equal(delaiTestIA(), 300000);
  definirDelaiTestIA(300000);
  assert.equal(delaiTestIA(), 300000);
  assert.throws(() => definirDelaiTestIA(1234), /Délai de test IA invalide/);
  definirDelaiTestIA(300000);
  assert.deepEqual(ARCHIVED_MODELS.map(({ id }) => id), ['minicpm-v-4.7-1b', 'gemma-4-e4b']);
  assert.ok(ARCHIVED_MODELS.every(({ warning }) => warning));
  const onboarding = readFileSync(fileURLToPath(new URL('../js/app.js', import.meta.url)), 'utf8');
  const settings = readFileSync(fileURLToPath(new URL('../js/vue-profil.js', import.meta.url)), 'utf8');
  const adapter = readFileSync(fileURLToPath(new URL('../js/ia-adaptateur.js', import.meta.url)), 'utf8');
  assert.match(onboarding, /Futur \/ appareils très haute mémoire \(2027\+\)/);
  assert.match(settings, /Futur \/ appareils très haute mémoire \(2027\+\)/);
  assert.match(onboarding, /risque élevé de manque de mémoire[\s\S]*?OOM/);
  assert.match(settings, /risque de manque de mémoire[\s\S]*?OOM/);
  assert.match(settings, /if \(!afterInstall\.installe\)[\s\S]*await testerModele\(modelId\)/);
  assert.match(adapter, /plugin\.load\(\{ id, \.\.\.modelParams, \.\.\.paramsPourModele\(id\) \}\)/);
});

test('IA locale : un modèle multimodal unique est chargé puis libéré après analyse', async () => {
  const { creerRuntimeStub, definirRuntimeLocal, analyserInventaireLocal } = await import('../js/ia-adaptateur.js');
  const stub = creerRuntimeStub({
    vision: [{ libelle_brut: 'Bocal de riz', confiance_pm: 910, quantite_estimee: 500, unite_estimee: 'g' }],
  });
  definirRuntimeLocal(stub);
  const r = await analyserInventaireLocal({ images: [new Blob(['image'])], emplacementId: 'zone-test', stock: [], ingredients: [] });
  assert.equal(r.vision[0].libelle_brut, 'Bocal de riz');
  assert.deepEqual(stub.journal.map((x) => x[0]), ['load', 'unload']);
  assert.equal(stub.journal[0][1], stub.journal[1][1]);
  assert.deepEqual(stub.journal[0][2], { nCtx: 1536, nBatch: 128, nUbatch: 128 });
  const { configurerModele, SLOTS } = await import('../js/ia-adaptateur.js');
  configurerModele('vision', SLOTS.vision.id);
  configurerModele('analyse', SLOTS.vision.id);
  const repli = creerRuntimeStub({ vision: [{ libelle_brut: 'Sel', confiance_pm: 700 }] });
  definirRuntimeLocal(repli);
  await analyserInventaireLocal({ images: [new Blob(['image'])], emplacementId: 'zone-test', stock: [], ingredients: [] });
  assert.deepEqual(repli.journal.map((x) => x[1]), [SLOTS.vision.id, SLOTS.vision.id]);
  definirRuntimeLocal(null);
});

test('configuration Gemma E4B existante migre vers Qwen3.5 2B', async () => {
  const { configurerModele, modeleConfigure, AI_MODELS } = await import('../js/ia-adaptateur.js');
  configurerModele('analyse', 'gemma-4-e4b');
  assert.equal(modeleConfigure('analyse'), AI_MODELS.qwen35_2b.id);
});

test('les modèles archivés ne peuvent pas lancer le test natif', async () => {
  const { runSequentialCheck } = await import('../js/ia-adaptateur.js');
  await assert.rejects(runSequentialCheck('gemma-4-e4b'), /archivé/);
  await assert.rejects(runSequentialCheck('minicpm-v-4.7-1b'), /archivé/);
  const inference = readFileSync(fileURLToPath(new URL('../native/android/LocalModelInferencePlugin.java', import.meta.url)), 'utf8');
  assert.match(inference, /Seuls les profils Qwen3\.5 actifs peuvent être chargés/);
  assert.match(inference, /Test refusé : " \+ id \+ " n’est pas un profil Qwen3\.5 actif/);
});

test('installation native : état persistant, téléchargement des paires et suppression', async () => {
  const { definirRuntimeLocal, configurerModele, statutModele, installerModele, importerModeleDisponible, importerModeleDepuisFichiers, desinstallerModele, analyserInventaireLocal, runSequentialCheck, SLOTS } = await import('../js/ia-adaptateur.js');
  const appels = [];
  const appelsInference = [];
  let installe = false;
  let actif = null;
  const plugin = {
    async status({ id }) { appels.push(['status', id]); return { id, installed: installe }; },
    async install({ id }) { appels.push(['install', id]); installe = true; return { id, installed: true }; },
    async importFromFiles({ id }) { appels.push(['import', id]); installe = true; return { id, installed: true }; },
    async uninstall({ id }) { appels.push(['uninstall', id]); installe = false; return { id, installed: false }; },
  };
  const inference = {
    async status({ id }) { return { id, active: actif === id }; },
    async load({ id, nCtx, nBatch, nUbatch }) { appelsInference.push(['load', id, { nCtx, nBatch, nUbatch }]); actif = id; },
    async unload({ id }) { appelsInference.push(['unload', id]); actif = null; },
    async runVision({ prompt, image }) {
      appelsInference.push(['vision', prompt, image]);
      return { text: '{"articles":[{"libelle_brut":"Lait","confiance_pm":900}]}' };
    },
    async runAnalysis({ prompt }) {
      appelsInference.push(['analysis', prompt]);
      return { text: '{"articles":[{"nom":"Lait","ingredient_connu":"lait","confiance_pm":900}]}' };
    },
    async runSequentialCheck({ slot }) {
      appelsInference.push(['check', slot]);
      return new Promise(() => {});
    },
    async cancelSequentialCheck() {
      appelsInference.push(['cancel-check']);
      return { cancelled: true };
    },
  };
  const precedent = globalThis.Capacitor;
  globalThis.Capacitor = { isNativePlatform: () => true, registerPlugin: (name) => name === 'LocalModelInstaller' ? plugin : inference };
  definirRuntimeLocal(null);
  configurerModele('vision', SLOTS.vision.id);
  configurerModele('analyse', SLOTS.analyse.id);
  try {
    assert.equal((await statutModele('analyse')).installe, false);
    await installerModele('analyse');
    assert.equal(importerModeleDisponible(), true);
    await importerModeleDepuisFichiers('analyse');
    const etat = await statutModele('analyse');
    assert.equal(etat.installe, true);
    assert.equal(etat.inferenceDisponible, true);
    const resultat = await analyserInventaireLocal({
      images: [new Blob(['jpeg data'], { type: 'image/jpeg' })],
      emplacementId: 'zone-test', stock: [{ nom: 'Farine' }], ingredients: [{ nom_normalise: 'lait' }],
    });
    assert.equal(resultat.articles[0].nom, 'Lait');
    assert.match(appelsInference[1][1], /<__media__>/);
    assert.equal(appelsInference[1][2], 'anBlZyBkYXRh');
    assert.match(appelsInference[2][1], /"Farine"/);
    await desinstallerModele('analyse');
    assert.equal((await statutModele('analyse')).installe, false);
    assert.deepEqual(appels.map(([action]) => action), ['status', 'install', 'import', 'status', 'uninstall', 'status']);
    assert.deepEqual(appelsInference.map(([action]) => action), ['load', 'vision', 'analysis', 'unload']);
    assert.equal(appels[0][1], SLOTS.analyse.id);
    assert.deepEqual(appelsInference[0][2], { nCtx: 2048, nBatch: 256, nUbatch: 128 });
    await assert.rejects(runSequentialCheck('vision', { timeoutMs: 1000 }), /Délai maximal de 1 s dépassé/);
    assert.deepEqual(appelsInference.slice(-2), [['check', SLOTS.vision.id], ['cancel-check']]);
  } finally {
    definirRuntimeLocal(null);
    if (precedent === undefined) delete globalThis.Capacitor;
    else globalThis.Capacitor = precedent;
  }
});

test('préparation Android : enregistre le plugin de modèles de façon idempotente', () => {
  const temporaire = mkdtempSync(join(tmpdir(), 'cuisine-magique-android-'));
  const androidRoot = join(temporaire, 'android');
  const llamaRoot = join(temporaire, 'native/llama.cpp');
  const java = join(temporaire, 'app/src/main/java/fr/cuisinemagique/app');
  const activityPath = join(androidRoot, 'app/src/main/java/fr/cuisinemagique/app/MainActivity.java');
  const manifestPath = join(androidRoot, 'app/src/main/AndroidManifest.xml');
  const gradlePath = join(androidRoot, 'app/build.gradle');
  const scriptPath = fileURLToPath(new URL('../scripts/prepare-android.mjs', import.meta.url));
  mkdirSync(join(androidRoot, 'app/src/main/java/fr/cuisinemagique/app'), { recursive: true });
  mkdirSync(join(androidRoot, 'app/src/main'), { recursive: true });
  mkdirSync(llamaRoot, { recursive: true });
  writeFileSync(activityPath, 'package fr.cuisinemagique.app;\nimport com.getcapacitor.BridgeActivity;\npublic class MainActivity extends BridgeActivity {}\n');
  writeFileSync(manifestPath, '<manifest xmlns:android="http://schemas.android.com/apk/res/android"></manifest>\n');
  writeFileSync(gradlePath, 'android {\n    defaultConfig {\n    }\n}\n');
  writeFileSync(join(llamaRoot, 'LICENSE'), 'MIT test license\n');

  try {
    execFileSync(process.execPath, [scriptPath, androidRoot, llamaRoot], { stdio: 'pipe' });
    execFileSync(process.execPath, [scriptPath, androidRoot, llamaRoot], { stdio: 'pipe' });
    const activity = readFileSync(activityPath, 'utf8');
    const manifest = readFileSync(manifestPath, 'utf8');
    const gradle = readFileSync(gradlePath, 'utf8');
    const gradleProperties = readFileSync(join(androidRoot, 'gradle.properties'), 'utf8');
    assert.match(activity, /registerPlugin\(LocalModelInstallerPlugin\.class\)/);
    assert.match(activity, /registerPlugin\(LocalModelInferencePlugin\.class\)/);
    assert.match(activity, /registerPlugin\(ModelManagerPlugin\.class\)/);
    assert.equal((activity.match(/LocalModelInstallerPlugin\.class/g) ?? []).length, 1);
    assert.equal((activity.match(/LocalModelInferencePlugin\.class/g) ?? []).length, 1);
    assert.equal((activity.match(/ModelManagerPlugin\.class/g) ?? []).length, 1);
    assert.equal((manifest.match(/android\.permission\.INTERNET/g) ?? []).length, 1);
    assert.match(gradle, /abiFilters 'arm64-v8a'/);
    assert.match(gradle, /externalNativeBuild\s*\{\s*cmake/);
    assert.match(gradle, /defaultConfig\s*\{[\s\S]*?externalNativeBuild\s*\{\s*cmake\s*\{\s*arguments "-DLLAMA_SOURCE_DIR=/);
    assert.match(gradle, /path file\('src\/main\/cpp\/CMakeLists\.txt'\)/);
    assert.match(gradleProperties, /org\.gradle\.jvmargs=-Xmx2g -XX:MaxMetaspaceSize=512m/);
    assert.match(gradleProperties, /org\.gradle\.workers\.max=2/);
    const installer = readFileSync(join(androidRoot, 'app/src/main/java/fr/cuisinemagique/app/nativeai/LocalModelInstallerPlugin.java'), 'utf8');
    assert.match(installer, /@CapacitorPlugin\(name = "LocalModelInstaller"\)/);
    assert.match(installer, /Intent\.ACTION_OPEN_DOCUMENT/);
    assert.match(installer, /Intent\.EXTRA_ALLOW_MULTIPLE, true/);
    assert.match(installer, /@ActivityCallback/);
    assert.match(installer, /setRequestProperty\("Range", "bytes=" \+ partialBytes \+ "-"\)/);
    assert.match(installer, /FileOutputStream\(partial, reprise\)/);
    const manager = readFileSync(join(androidRoot, 'app/src/main/java/fr/cuisinemagique/app/nativeai/ModelManagerPlugin.java'), 'utf8');
    assert.match(manager, /@CapacitorPlugin\(name = "ModelManager"\)/);
    assert.match(manager, /checkModelsStatus/);
    assert.match(manager, /importModelFromUri/);
    assert.match(manager, /downloadModel/);
    assert.match(manager, /setRequestProperty\("Range", "bytes=" \+ partialBytes \+ "-"\)/);
    assert.match(manager, /FileOutputStream\(partial, reprise\)/);
    assert.match(manager, /runSequentialCheck/);
    assert.match(manager, /cancelSequentialCheck/);
    assert.match(manager, /notifyCheckDiagnostic\(model,/);
    assert.match(manager, /Vérification des fichiers et ressources/);
    assert.match(manager, /new File\(getContext\(\)\.getFilesDir\(\), "models"\)/);
    assert.match(manager, /file\.length\(\) \+ ":" \+ file\.lastModified\(\)/);
    assert.match(manager, /GGUF_HEADER_CACHE/);
    assert.match(manager, /version == 2 \|\| version == 3/);
    assert.doesNotMatch(manager, /MessageDigest|SHA-256/);
    assert.match(manager, /ACTION_OPEN_DOCUMENT/);
    assert.match(manager, /\.part/);
    const inference = readFileSync(join(androidRoot, 'app/src/main/java/fr/cuisinemagique/app/nativeai/LocalModelInferencePlugin.java'), 'utf8');
    assert.match(inference, /AtomicBoolean cancelled/);
    const native = readFileSync(join(androidRoot, 'app/src/main/cpp/local_ai.cpp'), 'utf8');
    assert.match(native, /model_params\.progress_callback = continue_loading/);
    assert.match(native, /vision_params\.progress_callback = continue_loading/);
    assert.match(native, /context_params\.n_ctx = static_cast<uint32_t>\(n_ctx\)/);
    assert.match(native, /context_params\.n_batch = static_cast<uint32_t>\(n_batch\)/);
    assert.match(native, /context_params\.n_ubatch = static_cast<uint32_t>\(n_ubatch\)/);
    const cmake = readFileSync(join(androidRoot, 'app/src/main/cpp/CMakeLists.txt'), 'utf8');
    assert.match(cmake, /LLAMA_SOURCE_DIR/);
    assert.equal(readFileSync(join(androidRoot, 'app/src/main/assets/llama.cpp-LICENSE.txt'), 'utf8'), 'MIT test license\n');
  } finally {
    rmSync(temporaire, { recursive: true, force: true });
  }
});

test('test natif : valide la vision et la génération avec la configuration du profil', () => {
  const inference = readFileSync(fileURLToPath(new URL('../native/android/LocalModelInferencePlugin.java', import.meta.url)), 'utf8');
  const manager = readFileSync(fileURLToPath(new URL('../native/android/ModelManagerPlugin.java', import.meta.url)), 'utf8');
  const checkStart = inference.indexOf('static void runCheck(');
  const checkEnd = inference.indexOf('\n    private static void ensureLoadedWithStage', checkStart);
  assert.ok(checkStart >= 0 && checkEnd > checkStart);
  const check = inference.slice(checkStart, checkEnd);
  assert.match(check, /NativeLlama\.load\(model\.getAbsolutePath\(\), projector\.getAbsolutePath\(\),\s*expectedArchitecture\(id\), nCtx, nBatch, nUbatch\)/);
  assert.match(check, /NativeLlama\.load\(model\.getAbsolutePath\(\), "", expectedArchitecture\(id\),\s*nCtx, nBatch, nUbatch\)/);
  assert.match(check, /Diagnostic texte : chargement du GGUF sans mmproj/);
  assert.match(check, /Diagnostic vision : chargement du GGUF et du mmproj/);
  assert.match(check, /NativeLlama\.generateVisionDiagnostic/);
  assert.match(check, /nCtx != contextSize\(id\) \|\| nBatch != batchSize\(id\) \|\| nUbatch != ubatchSize\(id\)/);
  assert.match(check, /QWEN_4B_ID\.equals\(id\)[\s\S]*QWEN_2B_ID\.equals\(id\)/);
  assert.match(manager, /new File\(status\.getString\("modelPath"\)\)/);
  assert.match(manager, /new File\(status\.getString\("projectorPath"\)\)/);
  assert.match(manager, /"qwen35-4b"[\s\S]*?"mmproj-F16\.gguf"/);
  assert.match(manager, /"qwen35-2b"[\s\S]*?"mmproj-F16\.gguf"/);
  assert.match(manager, /notifyCheckDiagnostic\(model, phase, checkedModelFile, checkedProjectorFile, null, null\)/);
  const visionStart = check.indexOf('Bitmap bitmap =');
  const visionEnd = check.indexOf('\n        } finally {', visionStart);
  assert.ok(visionStart >= 0 && visionEnd > visionStart);
  const visionCheck = check.slice(visionStart, visionEnd);
  assert.match(visionCheck, /canvas\.drawText\("TEST"/);
  assert.match(visionCheck, /NativeLlama\.generateVisionDiagnostic\([\s\S]*?bytes\.toByteArray\(\), 16/);
  assert.match(visionCheck, /ensureTestOutput\(result, "TEST",/);
  assert.doesNotMatch(visionCheck, /generateText|contains\(/);
  assert.match(check, /NativeLlama\.generateText\("Réponds uniquement par TEST\.", 16\)/);
  assert.match(inference, /Seuls les profils Qwen3\.5 actifs peuvent être chargés/);
  assert.match(inference, /Les paramètres llama\.cpp ne correspondent pas au profil actif/);
  assert.match(inference, /result\.toUpperCase\(Locale\.ROOT\)\.contains\(expected\)/);
  const native = readFileSync(fileURLToPath(new URL('../native/android/local_ai.cpp', import.meta.url)), 'utf8');
  assert.match(native, /general\.architecture/);
  assert.match(native, /actual_arch != expected_arch/);
  assert.match(native, /actual_arch == "qwen35"/);
  assert.match(native, /Architecture GGUF incompatible/);

  const app = readFileSync(fileURLToPath(new URL('../js/app.js', import.meta.url)), 'utf8');
  const actionStart = app.indexOf("ACTIONS['onb-ia-installer-selection']");
  const actionEnd = app.indexOf("ACTIONS['onb-ia-importer']", actionStart);
  assert.ok(actionStart >= 0 && actionEnd > actionStart);
  const action = app.slice(actionStart, actionEnd);
  assert.match(action, /await runSequentialCheck\(model\.id\)/);
  assert.match(action, /S\.iaTestNatifEnCours/);
  assert.match(app, /delaiTestIA\(\)/);
  assert.match(app, /Copier le log/);
});

test('vidéo : extraction dépend des codecs WebView, le runtime natif ne reçoit que des images', () => {
  const photo = readFileSync(fileURLToPath(new URL('../js/vue-photo.js', import.meta.url)), 'utf8');
  const inference = readFileSync(fileURLToPath(new URL('../native/android/LocalModelInferencePlugin.java', import.meta.url)), 'utf8');
  const cmake = readFileSync(fileURLToPath(new URL('../native/android/CMakeLists.txt', import.meta.url)), 'utf8');
  assert.match(photo, /accept="video\/\*"/);
  assert.match(photo, /Format vidéo non pris en charge par ce navigateur/);
  assert.match(photo, /extraireVuesVideo/);
  assert.match(inference, /String encodedImage = call\.getString\("image"\)/);
  assert.match(inference, /NativeLlama\.generateVision\(prompt, image, 512\)/);
  assert.match(cmake, /set\(MTMD_VIDEO OFF CACHE BOOL "" FORCE\)/);
});

test('réconciliation photo : nouveau, identique ou ajustement, jamais addition implicite', () => {
  assert.deepEqual(deciderReconciliation(0, 1200), { action: 'nouveau', delta_base: 1200 });
  assert.deepEqual(deciderReconciliation(1200, 1200), { action: 'identique', delta_base: 0 });
  assert.deepEqual(deciderReconciliation(1200, 900), { action: 'ajustement', delta_base: -300 });
  assert.throws(() => deciderReconciliation(1.5, 2), /entiers/);
});
