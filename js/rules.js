// Règles déterministes (dossier §4.6). Aucune dépendance au navigateur ni à la base :
// ces fonctions sont testées sous Node (tests/rules.test.mjs).

/** Lit une quantité saisie : « 1,5 », « 1.5 », « 1/2 », « 1 1/2 ». Renvoie un nombre > 0 ou null. */
export function parseQuantite(texte) {
  if (typeof texte === 'number') return Number.isFinite(texte) && texte > 0 ? texte : null;
  const s = String(texte ?? '').trim().replace(',', '.');
  if (!s) return null;
  let m;
  let v;
  if ((m = s.match(/^(\d+)\s+(\d+)\/(\d+)$/))) v = Number(m[1]) + Number(m[2]) / Number(m[3]);
  else if ((m = s.match(/^(\d+)\/(\d+)$/))) v = Number(m[1]) / Number(m[2]);
  else if (/^\d*\.?\d+$/.test(s)) v = Number(s);
  else return null;
  return Number.isFinite(v) && v > 0 ? v : null;
}

/** Quantité saisie -> quantité de base entière (mg, µl, milli-pièces). */
export function versBase(quantite, unite) {
  return Math.round((quantite * unite.facteur_base_num) / unite.facteur_base_den);
}

/** Quantité de base -> quantité dans une unité donnée (nombre, non arrondi). */
export function depuisBase(base, unite) {
  return (base * unite.facteur_base_den) / unite.facteur_base_num;
}

/** Passage masse <-> volume : uniquement via la densité (mg/ml), sinon refusé. */
export function convertirDimension(base, de, vers, densiteMgParMl) {
  if (de === vers) return base;
  if (!densiteMgParMl) throw new Error('conversion masse-volume refusee : densite inconnue');
  if (de === 'masse' && vers === 'volume') return Math.round((base * 1000) / densiteMgParMl);
  if (de === 'volume' && vers === 'masse') return Math.round((base * densiteMgParMl) / 1000);
  throw new Error('conversion impossible entre ' + de + ' et ' + vers);
}

/** Mise à l'échelle : arrondi à la moitié supérieure, division entière (§4.6). */
export function mettreALEchelle(q, portionsRef, portionsCible) {
  return Math.floor((q * portionsCible * 2 + portionsRef) / (2 * portionsRef));
}

const nf = new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 2 });
export const formaterNombre = (n) => nf.format(n);

/** Affichage lisible d'une quantité de base selon sa dimension. */
export function formaterQuantite(base, dimension) {
  if (dimension === 'masse') {
    if (base < 1000) return `${formaterNombre(base)} mg`;
    if (base < 1_000_000) return `${formaterNombre(base / 1000)} g`;
    return `${formaterNombre(base / 1_000_000)} kg`;
  }
  if (dimension === 'volume') {
    if (base < 1000) return `${formaterNombre(base)} µl`;
    if (base < 1_000_000) return `${formaterNombre(base / 1000)} ml`;
    return `${formaterNombre(base / 1_000_000)} l`;
  }
  const n = base / 1000;
  return `${formaterNombre(n)} ${n > 1 ? 'pièces' : 'pièce'}`;
}

/** JSON canonique : clés triées, sans espaces. */
export function canonique(v) {
  if (Array.isArray(v)) return '[' + v.map(canonique).join(',') + ']';
  if (v && typeof v === 'object') {
    return '{' + Object.keys(v).sort().map((k) => JSON.stringify(k) + ':' + canonique(v[k])).join(',') + '}';
  }
  return JSON.stringify(v === undefined ? null : v);
}

/** Contenu figé d'une version (§4.6) : nature, portions, description, ingrédients et étapes ordonnés. */
export function contenuCanonique(version, ingredients, etapes) {
  const parRang = (a, b) => a.rang - b.rang;
  return {
    nature: version.nature,
    portions_ref: version.portions_ref,
    description: version.description ?? null,
    ingredients: [...ingredients].sort(parRang).map((i) => ({
      ingredient: i.ingredient_id,
      quantite_base: i.quantite_base ?? null,
      unite: i.unite_saisie_id ?? null,
      preparation: i.preparation ?? null,
      facultatif: Number(i.facultatif) ? 1 : 0,
    })),
    etapes: [...etapes].sort(parRang).map((e) => ({
      instruction: e.instruction,
      duree_s: e.duree_s ?? null,
      temperature_c: e.temperature_c ?? null,
    })),
  };
}

/** SHA-256 hexadécimal de l'UTF-8 du JSON canonique. */
export async function checksum(contenu) {
  const data = new TextEncoder().encode(canonique(contenu));
  const h = await crypto.subtle.digest('SHA-256', data);
  return [...new Uint8Array(h)].map((x) => x.toString(16).padStart(2, '0')).join('');
}

/** Lots triés « premier périmé, premier sorti » : dates proches d'abord, sans date en dernier. */
export function trierLotsFEFO(lots) {
  return [...lots].sort((a, b) => {
    if (!a.date_limite !== !b.date_limite) return a.date_limite ? -1 : 1;
    if (a.date_limite !== b.date_limite) return a.date_limite < b.date_limite ? -1 : 1;
    return String(a.cree_le).localeCompare(String(b.cree_le));
  });
}

/** Alertes allergènes d'une recette pour des restrictions données. L'absence d'info = « inconnu ». */
export function alertesAllergenes(ingredients, restrictions, statuts) {
  // ingredients: [{ingredient_id, nom}], restrictions: [{allergene_id, libelle, gravite, membre}],
  // statuts: Map "ingredient|allergene" -> statut
  const parAllergene = new Map();
  for (const r of restrictions) {
    if (!parAllergene.has(r.allergene_id)) parAllergene.set(r.allergene_id, { libelle: r.libelle, membres: [], gravites: new Set() });
    const e = parAllergene.get(r.allergene_id);
    e.membres.push(r.membre);
    e.gravites.add(r.gravite);
  }
  const alertes = [];
  for (const [aid, info] of parAllergene) {
    const presents = [];
    const inconnus = [];
    for (const ing of ingredients) {
      const s = statuts.get(ing.ingredient_id + '|' + aid);
      if (s === 'absent_verifie') continue;
      if (!s || s === 'inconnu') inconnus.push(ing.nom);
      else presents.push(ing.nom);
    }
    if (!presents.length && !inconnus.length) continue;
    alertes.push({
      niveau: presents.length ? 'danger' : 'inconnu',
      allergene: info.libelle,
      membres: [...new Set(info.membres)],
      gravites: [...info.gravites],
      presents,
      inconnus,
    });
  }
  return alertes;
}

/* ------------------------- tranche 2, étape 1 : code-barres ------------------------- */

/** Code-barres valide : 8, 12, 13 ou 14 chiffres, chiffre de contrôle GS1 correct (évite les lectures erronées). */
export function codeBarresValide(code) {
  const s = String(code ?? '').trim();
  if (!/^(\d{8}|\d{12,14})$/.test(s)) return false;
  const chiffres = [...s].map(Number);
  const controle = chiffres.pop();
  let somme = 0;
  chiffres.reverse().forEach((d, i) => { somme += d * (i % 2 === 0 ? 3 : 1); });
  return (10 - (somme % 10)) % 10 === controle;
}

const FACTEURS = { mg: ['masse', 1], g: ['masse', 1000], kg: ['masse', 1_000_000], ml: ['volume', 1000], cl: ['volume', 10_000], l: ['volume', 1_000_000] };

/** « 500 g », « 1,5 L », « 6 x 125 g » -> quantité de base (mg ou µl). Sinon null. */
export function parseQuantiteProduit(texte) {
  const s = String(texte ?? '').toLowerCase().replace(',', '.');
  const m = s.match(/^\s*(?:(\d+)\s*[x×]\s*)?(\d+(?:\.\d+)?)\s*(kg|mg|g|ml|cl|l)\b/);
  if (!m) return null;
  const [dimension, facteur] = FACTEURS[m[3]];
  const base = Math.round(Number(m[2]) * facteur * (m[1] ? Number(m[1]) : 1));
  return base > 0 ? { base, dimension } : null;
}

const normaliser = (s) => String(s ?? '').toLowerCase().replace(/œ/g, 'oe').replace(/æ/g, 'ae')
  .normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
const singulier = (m) => (m.length > 3 && m.endsWith('s') ? m.slice(0, -1) : m);
const mots = (s) => normaliser(s).split(' ').filter(Boolean).map(singulier);

/**
 * Propose des ingrédients pour un libellé de produit, avec une confiance en pour-mille.
 * Heuristique volontairement prudente (jamais 1000) : l'humain confirme toujours.
 */
export function proposerIngredient(libelle, ingredients, max = 3) {
  const motsLibelle = mots(libelle);
  if (!motsLibelle.length) return [];
  const ensemble = new Set(motsLibelle);
  const resultats = [];
  for (const ing of ingredients) {
    const motsIng = mots(ing.nom_normalise);
    if (!motsIng.length) continue;
    let score = 0;
    if (motsIng.length === motsLibelle.length && motsIng.every((m, i) => m === motsLibelle[i])) score = 900;
    else if (motsIng.every((m) => ensemble.has(m))) score = 800;
    else if (motsIng.some((m) => m.length >= 4 && ensemble.has(m))) score = 450;
    if (score) resultats.push({ ingredient_id: ing.id, nom: ing.nom_normalise, confiance_pm: score, poids: motsIng.join(' ').length });
  }
  return resultats
    .sort((a, b) => b.confiance_pm - a.confiance_pm || b.poids - a.poids || a.nom.localeCompare(b.nom, 'fr'))
    .slice(0, max)
    .map(({ poids, ...r }) => r);
}

export function libelleConfiance(pm) {
  if (pm >= 1000) return 'produit déjà confirmé';
  if (pm >= 800) return 'élevée';
  if (pm >= 500) return 'moyenne';
  if (pm > 0) return 'faible';
  return 'aucune proposition';
}


/** Décision pure de réconciliation photo : aucune addition implicite. */
export function deciderReconciliation(quantiteTheoriqueBase, quantiteObserveeBase) {
  for (const q of [quantiteTheoriqueBase, quantiteObserveeBase]) {
    if (!Number.isSafeInteger(q) || q < 0) throw new Error('Les quantités de réconciliation doivent être des entiers positifs ou nuls.');
  }
  if (quantiteTheoriqueBase === 0) return { action: 'nouveau', delta_base: quantiteObserveeBase };
  if (quantiteTheoriqueBase === quantiteObserveeBase) return { action: 'identique', delta_base: 0 };
  return { action: 'ajustement', delta_base: quantiteObserveeBase - quantiteTheoriqueBase };
}
