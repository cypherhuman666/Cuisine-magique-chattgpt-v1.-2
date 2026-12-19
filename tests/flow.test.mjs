// Parcours complet de la tranche 1 sur une vraie base SQLite (node:sqlite), avec les migrations
// du dépôt et la vraie couche domaine (js/data.js) : lot -> recette -> gel -> cuisine -> consommation -> solde.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { definirMoteur, appliquerPragmas, migrer, integrite, all, get, run } from '../js/db.js';
import * as D from '../js/data.js';
import { versBase, parseQuantite } from '../js/rules.js';

const lire = async (f) => readFileSync(new URL('../migrations/' + f, import.meta.url), 'utf8');
const base = JSON.parse(readFileSync(new URL('../data/ingredients-base.json', import.meta.url), 'utf8'));

function moteurNode() {
  const db = new DatabaseSync(':memory:');
  return {
    exec: (sql) => db.exec(sql),
    run: (sql, p = []) => { db.prepare(sql).run(...p); },
    all: (sql, p = []) => db.prepare(sql).all(...p).map((r) => ({ ...r })),
    export: () => new Uint8Array(),
  };
}
async function neuf() {
  definirMoteur(moteurNode());
  appliquerPragmas();
  await migrer(lire);
  return D.creerProfil({ pseudonyme: 'Panda', foyerNom: 'Maison', ingredientsBase: base });
}
const refus = (fn, fragment) => assert.throws(fn, (e) => e.message.includes(fragment), 'attendu: ' + fragment);
const ing = (nom) => get('SELECT * FROM ingredient WHERE nom_normalise=?', [nom]);
const unite = (code) => get('SELECT * FROM unite WHERE code=?', [code]);
const frigo = () => get("SELECT id FROM emplacement_stock WHERE nom='Frigo'").id;

test('démarrage : migrations, pragmas, intégrité, profil, référentiel', async () => {
  await neuf();
  assert.equal(get('SELECT COUNT(*) n FROM schema_migration').n, 5);
  assert.deepEqual(integrite(), { ok: true, cles_etrangeres: 0, integrity_check: 'ok' });
  assert.equal(D.emplacements().length, 3);
  assert.equal(D.ingredients().length, base.length);
  assert.ok(D.membres().length === 1);
});

test('T-01/T-02/T-03 : lot, mouvements, stock négatif refusé, comptage, jeter', async () => {
  await neuf();
  const farine = ing('farine');
  const lot = D.creerLot({ ingredientId: farine.id, quantiteBase: versBase(1, unite('kg')), uniteId: 'unite-kg', emplacementId: frigo() });
  assert.equal(D.soldeLot(lot), 1_000_000);
  assert.equal(get("SELECT COUNT(*) n FROM mouvement_stock WHERE lot_id=? AND type='initial'", [lot]).n, 1);
  D.enregistrerMouvement(lot, 'sortie', 200_000, null);
  assert.equal(D.soldeLot(lot), 800_000);
  refus(() => D.enregistrerMouvement(lot, 'sortie', 800_001, null), 'stock negatif');
  assert.equal(D.soldeLot(lot), 800_000, 'transaction annulée');
  D.enregistrerMouvement(lot, 'entree', 50_000, 'ajout');
  assert.deepEqual(D.comptage(lot, 850_000), { ecart: 0 });
  assert.deepEqual(D.comptage(lot, 700_000), { ecart: -150_000 });
  assert.equal(D.soldeLot(lot), 700_000);
  assert.equal(get('SELECT COUNT(*) n FROM comptage_stock').n, 1);
  const seqs = all('SELECT sequence_appareil s FROM mouvement_stock WHERE sequence_appareil IS NOT NULL ORDER BY s').map((r) => r.s);
  assert.deepEqual(seqs, [1, 2, 3], 'séquence monotone par appareil');
  D.jeterLot(lot);
  assert.equal(D.lotsActifs().length, 0);
  assert.equal(D.soldeLot(lot), 0);
});

test('mouvements immuables, y compris INSERT OR REPLACE (recursive_triggers)', async () => {
  await neuf();
  const lot = D.creerLot({ ingredientId: ing('lait').id, quantiteBase: 1_000_000, uniteId: 'unite-l', emplacementId: frigo() });
  refus(() => run("UPDATE mouvement_stock SET delta_base=1 WHERE lot_id=?", [lot]), 'immuable');
  refus(() => run("DELETE FROM mouvement_stock WHERE lot_id=?", [lot]), 'supprime');
  refus(() => run("INSERT OR REPLACE INTO mouvement_stock(id,lot_id,type,delta_base,utilisateur_id,appareil_id,sequence_appareil,horodatage_client,cree_le) VALUES(?,?,'initial',5,?,?,NULL,'x','x')",
    ['init-' + lot, lot, D.ctx.userId, D.ctx.deviceId]), 'remplacement interdit');
  assert.equal(D.soldeLot(lot), 1_000_000);
});

async function recetteCrepes() {
  const { versionId } = D.creerRecette({ titre: 'Crêpes', nature: 'personnelle', portions: 4, description: '' });
  D.sauverBrouillon(versionId, {
    portions: 4, description: '',
    ingredients: [
      { ingredient_id: ing('farine').id, quantite_base: versBase(250, unite('g')), unite_id: 'unite-g' },
      { ingredient_id: ing('lait').id, quantite_base: versBase(50, unite('cl')), unite_id: 'unite-cl' },
      { ingredient_id: ing('œuf').id, quantite_base: versBase(3, unite('piece')), unite_id: 'unite-piece' },
      { ingredient_id: ing('sel').id },
    ],
    etapes: [{ instruction: 'Mélanger la farine et les œufs.' }, { instruction: 'Laisser reposer.', duree_s: 1800 }],
  });
  return versionId;
}

test('T-04/T-05/T-06 : brouillon, gel exigeant contenu, immuabilité, variante, checksum', async () => {
  await neuf();
  const { versionId: vide } = D.creerRecette({ titre: 'Vide', nature: 'personnelle', portions: 2 });
  await assert.rejects(D.figerVersion(vide), /aucun ingredient/);
  const vid = await recetteCrepes();
  await D.figerVersion(vid);
  assert.equal(get('SELECT statut FROM version_recette WHERE id=?', [vid]).statut, 'figee');
  assert.deepEqual(await D.verifierVersion(vid), { applicable: true, ok: true });
  refus(() => D.sauverBrouillon(vid, { portions: 4, ingredients: [], etapes: [] }), 'figee');
  refus(() => run('UPDATE etape_recette SET instruction=? WHERE version_id=?', ['x', vid]), 'immuable');
  const v2 = D.creerVariante(vid);
  const c = D.chargerVersion(v2);
  assert.equal(c.version.nature, 'variante');
  assert.equal(c.version.numero, 2);
  assert.equal(c.version.version_parente_id, vid);
  assert.equal(c.ingredients.length, 4);
  assert.equal(c.version.statut, 'brouillon');
  // une variante doit avoir un parent figé
  refus(() => D.creerVariante(v2), 'non figee');
});

test('T-07 à T-10 : cuisine, consommation proposée puis validée, solde, original intact', async () => {
  await neuf();
  const farine = D.creerLot({ ingredientId: ing('farine').id, quantiteBase: 500_000, uniteId: 'unite-g', emplacementId: frigo(), dateLimite: '2027-01-01' });
  const farine2 = D.creerLot({ ingredientId: ing('farine').id, quantiteBase: 500_000, uniteId: 'unite-g', emplacementId: frigo(), dateLimite: '2026-12-20' });
  const lait = D.creerLot({ ingredientId: ing('lait').id, quantiteBase: 1_000_000, uniteId: 'unite-l', emplacementId: frigo() });
  const vid = await recetteCrepes();
  refus(() => D.demarrerRealisation(vid, 4), 'non figee');
  await D.figerVersion(vid);
  const rid = D.demarrerRealisation(vid, 8); // double de la référence
  const r = D.chargerRealisation(rid);
  const parNom = Object.fromEntries(r.consommations.map((c) => [c.nom, c]));
  assert.equal(parNom['farine'].quantite_proposee_base, 500_000);
  assert.equal(parNom['lait'].quantite_proposee_base, 1_000_000);
  assert.equal(parNom['œuf'].quantite_proposee_base, 6_000);
  assert.equal(parNom['sel'], undefined, 'ligne « au goût » jamais proposée');
  D.majEtape(rid, 2);
  assert.equal(D.chargerRealisation(rid).realisation.etape_courante, 2);
  // premier lot proposé = date limite la plus proche
  assert.equal(D.lotsPourIngredient(ing('farine').id)[0].id, farine2);
  D.validerConsommation(parNom['farine'].id, farine2, 500_000);
  assert.equal(D.soldeLot(farine2), 0);
  assert.equal(D.soldeLot(farine), 500_000);
  // consommation supérieure au stock : refusée, rien n'est écrit
  refus(() => D.validerConsommation(parNom['lait'].id, lait, 1_000_001), 'stock negatif');
  assert.equal(D.soldeLot(lait), 1_000_000);
  assert.equal(get('SELECT statut FROM consommation_realisation WHERE id=?', [parNom['lait'].id]).statut, 'proposee');
  // mauvais lot (autre ingrédient) : refusé
  refus(() => D.validerConsommation(parNom['lait'].id, farine, 1000), 'incoherent');
  D.validerConsommation(parNom['lait'].id, lait, 1_000_000);
  D.refuserConsommation(parNom['œuf'].id);
  // une validation est définitive
  refus(() => run("UPDATE consommation_realisation SET quantite_validee_base=1 WHERE id=?", [parNom['lait'].id]), 'immuable');
  D.cloreRealisation(rid, 'terminee', { note: 4, commentaire: 'Très bon' });
  assert.equal(D.realisationEnCours(), null);
  refus(() => run("UPDATE realisation SET etape_courante=3 WHERE id=?", [rid]), 'immuable');
  assert.equal(get('SELECT note FROM note_realisation').note, 4);
  assert.equal(D.lotsActifs().length, 1);
  assert.deepEqual(integrite().ok, true);
});

test('allergènes : restriction du foyer + inconnu tant que non vérifié', async () => {
  await neuf();
  const vid = await recetteCrepes();
  const membre = D.membres()[0];
  D.definirRestriction(membre.id, 'alg-lait', 'allergie');
  refus(() => D.definirRestriction(membre.id, 'alg-oeufs', 'inferee'), 'CHECK');
  const ingr = D.chargerVersion(vid).ingredients;
  let a = D.alertesRecette(ingr);
  assert.equal(a.length, 1);
  assert.equal(a[0].niveau, 'inconnu', 'aucune donnée = inconnu, pas absent');
  run("INSERT INTO ingredient_allergene(ingredient_id,allergene_id,statut) VALUES(?,?,'present_confirme')", [ing('lait').id, 'alg-lait']);
  a = D.alertesRecette(ingr);
  assert.equal(a[0].niveau, 'danger');
  assert.deepEqual(a[0].presents, ['lait']);
  refus(() => run("INSERT INTO ingredient_allergene(ingredient_id,allergene_id,statut) VALUES(?,?,'absent_verifie')", [ing('farine').id, 'alg-lait']), 'CHECK');
});

test('T-11 : anonymisation sans perte d\'historique ; utilisateur non supprimable', async () => {
  await neuf();
  D.creerLot({ ingredientId: ing('farine').id, quantiteBase: 1000, uniteId: 'unite-g', emplacementId: frigo() });
  refus(() => run('DELETE FROM utilisateur WHERE id=?', [D.ctx.userId]), 'FOREIGN KEY');
  D.anonymiser();
  assert.deepEqual(D.profil().statut, 'anonymise');
  assert.equal(D.lotsActifs().length, 1);
});

test('saisie : quantités décimales et fractions vers la base', async () => {
  assert.equal(versBase(parseQuantite('1,5'), unite_kg()), 1_500_000);
  function unite_kg() { return { facteur_base_num: 1_000_000, facteur_base_den: 1 }; }
});

test('reconnaissance : proposition, confirmation humaine obligatoire, produit mémorisé (RG-20)', async () => {
  await neuf();
  const lait = ing('lait');
  const { propositionId } = D.creerPropositionScan({ libelle: 'Lait demi-écrémé', ingredientId: lait.id, confiance: 800 });
  assert.equal(get('SELECT statut FROM proposition_reconnaissance WHERE id=?', [propositionId]).statut, 'proposee');
  assert.equal(D.lotsActifs().length, 0, 'rien n\'entre en stock sans confirmation');
  // un lot lié à une proposition non confirmée est refusé par la base
  refus(() => run(`INSERT INTO lot_alimentaire(id,foyer_id,emplacement_id,ingredient_id,quantite_initiale_base,unite_saisie_id,proposition_id,utilisateur_id,appareil_id,cree_le)
    VALUES('x',?,?,?,1000,'unite-ml',?,?,?,'t')`, [D.ctx.foyerId, frigo(), lait.id, propositionId, D.ctx.userId, D.ctx.deviceId]), 'proposition non confirmee');
  const lot = D.confirmerEtCreerLot({ propositionId, ingredientId: lait.id, ingredientPropose: lait.id, code: '3017620422003', libelle: 'Lait demi-écrémé', marque: 'Marque',
    quantiteBase: 1_000_000, uniteId: 'unite-l', emplacementId: frigo(), dateLimite: '2027-01-10' });
  assert.equal(D.soldeLot(lot), 1_000_000);
  assert.equal(get('SELECT statut FROM proposition_reconnaissance WHERE id=?', [propositionId]).statut, 'confirmee');
  const produit = D.produitParCode('3017620422003');
  assert.equal(produit.ingredient_id, lait.id);
  assert.equal(get('SELECT produit_id, proposition_id FROM lot_alimentaire WHERE id=?', [lot]).produit_id, produit.id);
  // second scan du même code : le produit est connu ; le même code ne crée pas de doublon
  const p2 = D.creerPropositionScan({ libelle: produit.libelle, ingredientId: produit.ingredient_id, produitId: produit.id, confiance: 1000 });
  D.confirmerEtCreerLot({ propositionId: p2.propositionId, ingredientId: lait.id, ingredientPropose: lait.id, code: '3017620422003', quantiteBase: 500_000, uniteId: 'unite-l', emplacementId: frigo() });
  assert.equal(get('SELECT COUNT(*) n FROM produit').n, 1);
  assert.equal(D.lotsActifs().length, 2);
});

test('reconnaissance : correction humaine, refus, produit rattaché à un autre ingrédient', async () => {
  await neuf();
  const { propositionId } = D.creerPropositionScan({ libelle: 'Produit ?', ingredientId: ing('farine').id, confiance: 450 });
  D.confirmerEtCreerLot({ propositionId, ingredientId: ing('sucre').id, ingredientPropose: ing('farine').id, code: '5449000000996', libelle: 'Produit ?',
    quantiteBase: 1_000_000, uniteId: 'unite-kg', emplacementId: frigo() });
  const prop = get('SELECT statut, ingredient_id FROM proposition_reconnaissance WHERE id=?', [propositionId]);
  assert.equal(prop.statut, 'corrigee');
  assert.equal(prop.ingredient_id, ing('sucre').id);
  // sans proposition initiale (choix manuel) : « corrigée »
  const m = D.creerPropositionScan({ libelle: 'code-barres 1', confiance: 0 });
  D.confirmerEtCreerLot({ propositionId: m.propositionId, ingredientId: ing('sel').id, ingredientPropose: null, quantiteBase: 500_000, uniteId: 'unite-g', emplacementId: frigo() });
  assert.equal(get('SELECT statut FROM proposition_reconnaissance WHERE id=?', [m.propositionId]).statut, 'corrigee');
  // le même code, corrigé vers un autre ingrédient : le produit garde son rattachement, le lot n'y est pas lié
  const p3 = D.creerPropositionScan({ libelle: 'x', ingredientId: ing('farine').id, confiance: 500 });
  const lot = D.confirmerEtCreerLot({ propositionId: p3.propositionId, ingredientId: ing('farine').id, ingredientPropose: ing('farine').id, code: '5449000000996', quantiteBase: 1000, uniteId: 'unite-g', emplacementId: frigo() });
  assert.equal(get('SELECT produit_id FROM lot_alimentaire WHERE id=?', [lot]).produit_id, null);
  assert.equal(D.produitParCode('5449000000996').ingredient_id, ing('sucre').id);
  // refus
  const r = D.creerPropositionScan({ libelle: 'Mauvaise lecture', confiance: 300 });
  D.refuserProposition(r.propositionId);
  assert.equal(get('SELECT statut FROM proposition_reconnaissance WHERE id=?', [r.propositionId]).statut, 'refusee');
  assert.equal(D.lotsActifs().length, 3);
  // transaction atomique : unité incompatible -> rien n'est écrit (ni lot, ni produit, ni confirmation)
  const q = D.creerPropositionScan({ libelle: 'Lait', ingredientId: ing('lait').id, confiance: 800 });
  refus(() => D.confirmerEtCreerLot({ propositionId: q.propositionId, ingredientId: ing('lait').id, ingredientPropose: ing('lait').id, code: '3017620422003', libelle: 'Lait',
    quantiteBase: 1000, uniteId: 'unite-g', emplacementId: frigo() }), 'dimension');
  assert.equal(D.produitParCode('3017620422003'), null);
  assert.equal(get('SELECT statut FROM proposition_reconnaissance WHERE id=?', [q.propositionId]).statut, 'proposee');
  assert.equal(integrite().ok, true);
});

test('photo de placard : propositions, revue confirmée en une transaction, ingrédient créé, refus', async () => {
  await neuf();
  const avant = D.ingredients().length;
  const { ids } = D.creerPropositionsPhoto([
    { libelle: 'Lait', ingredientId: ing('lait').id, confiance: 900 },
    { libelle: 'Moutarde', ingredientId: null, confiance: 600 },
    { libelle: 'Truc flou', ingredientId: null, confiance: 200 },
    { libelle: 'Farine', ingredientId: ing('farine').id, confiance: 800 },
  ], frigo());
  assert.equal(D.lotsActifs().length, 0, 'aucun stock sans confirmation');
  assert.equal(get('SELECT COUNT(*) n FROM capture').n, 1);
  const n = D.confirmerSelectionPhoto({ emplacementId: frigo(), lignes: [
    { propositionId: ids[0], inclus: true, ingredientId: ing('lait').id, ingredientPropose: ing('lait').id, quantiteBase: 1_000_000, uniteId: 'unite-l' },
    { propositionId: ids[1], inclus: true, ingredientId: null, nouvelIngredient: { nom: ' Moutarde ', dimension: 'compte' }, ingredientPropose: null, quantiteBase: 2000, uniteId: 'unite-piece' },
    { propositionId: ids[2], inclus: false },
    { propositionId: ids[3], inclus: true, ingredientId: ing('sucre').id, ingredientPropose: ing('farine').id, quantiteBase: 500_000, uniteId: 'unite-g' },
  ] });
  assert.equal(n, 3);
  const statut = (id) => get('SELECT statut FROM proposition_reconnaissance WHERE id=?', [id]).statut;
  assert.deepEqual(ids.map(statut), ['confirmee', 'corrigee', 'refusee', 'corrigee']);
  assert.equal(D.ingredients().length, avant + 1);
  assert.equal(ing('moutarde').dimension_base, 'compte');
  assert.equal(D.lotsActifs().length, 3);
  // atomicité : une unité incompatible annule toute la revue
  const { ids: ids2 } = D.creerPropositionsPhoto([{ libelle: 'Riz', ingredientId: ing('riz').id, confiance: 800 }, { libelle: 'Huile', ingredientId: ing('huile d\'olive').id, confiance: 800 }], frigo());
  refus(() => D.confirmerSelectionPhoto({ emplacementId: frigo(), lignes: [
    { propositionId: ids2[0], inclus: true, ingredientId: ing('riz').id, ingredientPropose: ing('riz').id, quantiteBase: 1_000_000, uniteId: 'unite-g' },
    { propositionId: ids2[1], inclus: true, ingredientId: ing('huile d\'olive').id, ingredientPropose: ing('huile d\'olive').id, quantiteBase: 5000, uniteId: 'unite-g' },
  ] }), 'dimension');
  assert.equal(D.lotsActifs().length, 3, 'rien n\'a été ajouté');
  assert.equal(statut(ids2[0]), 'proposee');
  assert.equal(integrite().ok, true);
});


test('Phase 2 : zones hiérarchiques, double photo sans addition, comptage T-03 sur écart', async () => {
  await neuf();
  const placard = D.emplacements().find((e) => e.nom === 'Placard');
  const etagere = D.creerEmplacement({ nom: 'Étagère 1', type: 'placard', parentId: placard.id });
  assert.equal(D.emplacements().find((e) => e.id === etagere).parent_id, placard.id);
  D.renommerEmplacement(etagere, 'Étagère principale');
  assert.equal(D.emplacements().find((e) => e.id === etagere).nom, 'Étagère principale');
  const farine = ing('farine');
  const premier = D.creerPropositionsPhoto([{ libelle: 'Farine', ingredientId: farine.id, confiance: 900 }], etagere);
  D.confirmerSelectionPhoto({ emplacementId: etagere, lignes: [{ propositionId: premier.ids[0], inclus: true, ingredientId: farine.id, ingredientPropose: farine.id, quantiteBase: 500000, uniteId: 'unite-g' }] });
  assert.equal(D.stockZone(etagere).reduce((s, x) => s + x.quantite_base, 0), 500000);
  const avantMouvements = get('SELECT COUNT(*) n FROM mouvement_stock').n;
  const second = D.creerPropositionsPhoto([{ libelle: 'Farine', ingredientId: farine.id, confiance: 950 }], etagere);
  D.confirmerSelectionPhoto({ emplacementId: etagere, lignes: [{ propositionId: second.ids[0], inclus: true, ingredientId: farine.id, ingredientPropose: farine.id, quantiteBase: 500000, uniteId: 'unite-g' }] });
  assert.equal(get('SELECT COUNT(*) n FROM mouvement_stock').n, avantMouvements, 'quantité identique = aucun mouvement');
  const third = D.creerPropositionsPhoto([{ libelle: 'Farine', ingredientId: farine.id, confiance: 950 }], etagere);
  D.confirmerSelectionPhoto({ emplacementId: etagere, lignes: [{ propositionId: third.ids[0], inclus: true, ingredientId: farine.id, ingredientPropose: farine.id, quantiteBase: 300000, uniteId: 'unite-g' }] });
  assert.equal(D.stockZone(etagere).reduce((s, x) => s + x.quantite_base, 0), 300000);
  assert.equal(get("SELECT COUNT(*) n FROM mouvement_stock WHERE type='ajustement' AND motif='inventaire'").n, 1);
  assert.equal(get('SELECT COUNT(*) n FROM comptage_stock').n, 1);
  assert.equal(integrite().ok, true);
});

test('Phase 2 : une proposition photo non confirmée ne crée jamais de lot', async () => {
  await neuf();
  const { ids } = D.creerPropositionsPhoto([{ libelle: 'Lait', ingredientId: ing('lait').id, confiance: 800 }], frigo());
  refus(() => run(`INSERT INTO lot_alimentaire(id,foyer_id,emplacement_id,ingredient_id,quantite_initiale_base,unite_saisie_id,proposition_id,utilisateur_id,appareil_id,cree_le)
    VALUES('phase2-refus',?,?,?,1000000,'unite-l',?,?,?,'t')`, [D.ctx.foyerId, frigo(), ing('lait').id, ids[0], D.ctx.userId, D.ctx.deviceId]), 'proposition non confirmee');
  assert.equal(D.lotsActifs().length, 0);
  assert.equal(get('SELECT statut FROM proposition_reconnaissance WHERE id=?', [ids[0]]).statut, 'proposee');
});


test('Phase 2 : les absents ne sont pas supprimés ; épuisé et déplacé nécessitent un choix', async () => {
  await neuf();
  const farine = ing('farine');
  const lot = D.creerLot({ ingredientId: farine.id, quantiteBase: 250000, uniteId: 'unite-g', emplacementId: frigo() });
  assert.equal(D.absentsPotentielsPhoto(frigo(), []).length, 1, 'l’absence est seulement signalée');
  assert.equal(D.soldeLot(lot), 250000, 'aucune suppression automatique');
  const autre = D.creerEmplacement({ nom: 'Étagère déplacée', type: 'placard' });
  D.deplacerLot(lot, autre);
  assert.equal(D.stockZone(frigo()).length, 0);
  assert.equal(D.stockZone(autre)[0].lot_id, lot);
  D.marquerLotEpuise(lot);
  assert.equal(D.soldeLot(lot), 0);
  assert.equal(get("SELECT COUNT(*) n FROM comptage_stock WHERE lot_id=?", [lot]).n, 1);
});
