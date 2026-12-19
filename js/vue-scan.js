// Scanner un produit : code-barres (caméra, photo ou saisie) -> proposition -> confirmation humaine -> lot.
// Rien n'entre en stock sans votre confirmation (RG-20). Toutes les opérations restent locales.
import * as D from './data.js';
import { S, ACTIONS, BIND, render } from './etat.js';
import { esc, options, toast, UNITE_DEFAUT } from './ui.js';
import { codeBarresValide, proposerIngredient, versBase, parseQuantite, libelleConfiance } from './rules.js';

const supporte = () => 'BarcodeDetector' in window;
let flux = null, minuteur = null, detecteur = null;

const detecter = () => (detecteur ??= new BarcodeDetector({ formats: ['ean_13', 'ean_8', 'upc_a', 'upc_e'] }));
function arreterCamera() {
  clearInterval(minuteur); minuteur = null;
  flux?.getTracks().forEach((t) => t.stop());
  flux = null;
}
export const scanActif = () => !!S.scan;

export function ouvrirScan() { S.scan = { etape: 'choix' }; render(); }

/* --------------------------------------- vues --------------------------------------- */
export function vueScan() {
  const sc = S.scan;
  const retour = '<div class="barre"><button class="btn" data-act="scan-retour">‹ Inventaire</button></div>';
  if (sc.etape === 'camera') {
    return `<section class="ecran">${retour}<h1>Scanner un produit</h1>
      <video id="scan-video" class="camera" playsinline muted autoplay></video>
      <p class="aide">Placez le code-barres bien à plat dans l'image. La lecture reste sur votre téléphone.</p>
      <button class="btn" data-act="scan-choix">Saisir le numéro à la place</button></section>`;
  }
  if (sc.etape === 'resultat') return vueResultat(sc, retour);
  if (sc.etape === 'proposition') return vueProposition(sc, retour);
  return `<section class="ecran">${retour}<h1>Scanner un produit</h1>
    <p class="aide">Lisez le code-barres d'un produit pour l'ajouter au stock. L'application propose un ingrédient ; <strong>c'est vous qui confirmez</strong>.</p>
    ${sc.erreur ? `<div class="bandeau danger" role="alert">${esc(sc.erreur)}</div>` : ''}
    <div class="actions-bas">
      ${supporte() ? `<button class="btn primaire grand" data-act="scan-camera">Scanner avec la caméra</button>
        <label class="btn grand fichier">Photographier un code-barres<input type="file" id="scan-photo" accept="image/*" capture="environment" hidden></label>`
        : '<div class="bandeau" role="note">Ce navigateur ne sait pas lire les codes-barres automatiquement. Saisissez le numéro imprimé sous le code-barres.</div>'}
    </div>
    <h2>Ou saisir le numéro</h2>
    <label>Numéro du code-barres (8 à 14 chiffres)<input id="scan-code" inputmode="numeric" autocomplete="off" placeholder="ex. 3017620422003"></label>
    <button class="btn" data-act="scan-saisie">Rechercher ce numéro</button>
    <p class="aide">Pour un produit sans code-barres (fruits, légumes en vrac), utilisez « Ajouter un lot ».</p>
  </section>`;
}

function vueResultat(sc, retour) {
  return `<section class="ecran">${retour}<h1>Produit inconnu ici</h1>
    <p>Code-barres <strong>${esc(sc.code)}</strong> : il n'a pas encore été enregistré sur ce téléphone.</p>
    <div class="carte pad"><h2>Mode hors ligne</h2>
      <p class="aide">Aucune recherche en ligne n'est effectuée. Choisissez l'ingrédient manuellement ; le produit sera enregistré localement après confirmation.</p>
    </div>
    <div class="actions-bas"><button class="btn" data-act="scan-manuel">Choisir l'ingrédient moi-même</button></div>
  </section>`;
}

function vueProposition(sc, retour) {
  const ings = D.ingredients();
  const ing = ings.find((i) => i.id === sc.ingredientId);
  const unites = ing ? D.unites().filter((u) => u.dimension === ing.dimension_base) : [];
  const emps = D.emplacements();
  const pct = Math.round(sc.confiance / 10);
  return `<section class="ecran">${retour}<h1>Confirmer l'ajout</h1>
    <div class="carte pad">
      <p><strong>${esc(sc.libelle || 'Produit sans nom')}</strong>${sc.marque ? ` <span class="meta">· ${esc(sc.marque)}</span>` : ''}</p>
      <p class="meta">Code ${esc(sc.code)} · ${esc(sc.source)}</p>
      <p>Confiance de la proposition : <strong>${pct} %</strong> <span class="puce">${esc(libelleConfiance(sc.confiance))}</span></p>
    </div>
    <div class="bandeau" role="note">Rien n'est ajouté au stock tant que vous n'avez pas confirmé. Vérifiez l'ingrédient proposé et corrigez-le si besoin.</div>
    <label>Ingrédient<select data-bind="scan.ingredientId"><option value="" ${ing ? '' : 'selected'}>— choisir —</option>${options(ings, 'id', (i) => i.nom_normalise, sc.ingredientId)}</select></label>
    ${ing ? `<div class="duo"><label>Quantité<input inputmode="decimal" value="${esc(sc.qteTexte)}" data-bind="scan.qteTexte" placeholder="ex. 500"></label>
      <label>Unité<select data-bind="scan.uniteId">${options(unites, 'id', (u) => u.symbole, sc.uniteId)}</select></label></div>
      <label>Emplacement<select data-bind="scan.empId">${options(emps, 'id', (e) => e.nom, sc.empId)}</select></label>
      <label>Date limite (facultatif)<input type="date" value="${esc(sc.dlc)}" data-bind="scan.dlc"></label>` : '<p class="aide">Choisissez d\'abord l\'ingrédient.</p>'}
    <div class="actions-bas"><button class="btn primaire" data-act="scan-confirmer">Confirmer et ajouter au stock</button>
      <button class="btn danger" data-act="scan-refuser">Refuser cette proposition</button></div>
  </section>`;
}

/* ----------------------------------- caméra et photo ----------------------------------- */
async function demarrerCamera() {
  try {
    flux = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false });
    const v = document.getElementById('scan-video');
    if (!v || S.scan?.etape !== 'camera') { arreterCamera(); return; }
    v.srcObject = flux;
    await v.play();
    minuteur = setInterval(async () => {
      try {
        const r = await detecter().detect(v);
        const code = r.map((x) => x.rawValue).find(codeBarresValide);
        if (code) { navigator.vibrate?.(80); arreterCamera(); apresCode(code); }
      } catch { /* image pas prête : on réessaie */ }
    }, 350);
  } catch (e) {
    arreterCamera();
    S.scan = { etape: 'choix', erreur: 'La caméra n\'est pas disponible ou l\'accès a été refusé. Vous pouvez photographier le code ou saisir son numéro.' };
    render();
  }
}

/** Après chaque rendu : démarre ou arrête la caméra selon l'écran, branche la photo. */
export function apresRenduScan() {
  const actif = S.onglet === 'inventaire' && S.scan?.etape === 'camera';
  if (!actif) arreterCamera();
  else if (!flux) demarrerCamera();
  else { const v = document.getElementById('scan-video'); if (v && v.srcObject !== flux) { v.srcObject = flux; v.play().catch(() => {}); } }
  const photo = document.getElementById('scan-photo');
  if (photo) photo.onchange = lirePhoto;
}

async function lirePhoto(ev) {
  const f = ev.target.files[0];
  if (!f) return;
  try {
    const image = await createImageBitmap(f);
    const code = (await detecter().detect(image)).map((x) => x.rawValue).find(codeBarresValide);
    if (code) apresCode(code);
    else toast('Aucun code-barres lisible sur cette photo. Rapprochez-vous, ou saisissez le numéro.', 'erreur');
  } catch { toast('Cette photo n\'a pas pu être lue.', 'erreur'); }
}

/* ------------------------------------- déroulé ------------------------------------- */
function apresCode(code) {
  const local = D.produitParCode(code);
  S.scan = { etape: 'resultat', code, off: { etat: 'idle' } };
  if (local) {
    ouvrirProposition({ libelle: local.libelle, marque: local.marque, ingredientId: local.ingredient_id, confiance: 1000, produitId: local.id, source: 'Produit déjà confirmé sur ce téléphone' });
  } else render();
}

function ouvrirProposition({ libelle, marque, ingredientId = null, confiance = 0, produitId = null, source, quantite = null }) {
  const sc = S.scan;
  const ings = D.ingredients();
  if (!ingredientId) {
    const [meilleur] = proposerIngredient(libelle, ings);
    if (meilleur) { ingredientId = meilleur.ingredient_id; confiance = meilleur.confiance_pm; } else confiance = 0;
  }
  const libelleBrut = libelle || ('code-barres ' + sc.code);
  const { propositionId } = D.creerPropositionScan({ libelle: libelleBrut, ingredientId, produitId, confiance });
  const ing = ings.find((i) => i.id === ingredientId);
  const prefill = quantite && ing && quantite.dimension === ing.dimension_base ? String(Math.round(quantite.base / 10) / 100).replace('.', ',') : '';
  S.scan = {
    ...sc, etape: 'proposition', libelle: libelleBrut, marque, source, confiance, propositionId, ingredientPropose: ingredientId, ingredientId,
    qteTexte: prefill, uniteId: ing ? UNITE_DEFAUT[ing.dimension_base] : '', empId: D.emplacements()[0]?.id, dlc: '', quantite,
  };
  render();
}

BIND.scan = (el, cle) => {
  const sc = S.scan;
  sc[cle] = el.value;
  if (cle === 'ingredientId') {
    const ing = D.ingredients().find((i) => i.id === el.value);
    sc.uniteId = ing ? UNITE_DEFAUT[ing.dimension_base] : '';
    if (sc.quantite && ing && sc.quantite.dimension === ing.dimension_base && !sc.qteTexte) sc.qteTexte = String(Math.round(sc.quantite.base / 10) / 100).replace('.', ',');
    render();
  }
};

ACTIONS['scan-ouvrir'] = () => ouvrirScan();
ACTIONS['scan-retour'] = () => { arreterCamera(); S.scan = null; render(); };
ACTIONS['scan-choix'] = () => { arreterCamera(); S.scan = { etape: 'choix' }; render(); };
ACTIONS['scan-camera'] = () => { S.scan = { etape: 'camera' }; render(); };
ACTIONS['scan-saisie'] = () => {
  const code = document.getElementById('scan-code').value.replace(/\s/g, '');
  if (!codeBarresValide(code)) { toast('Ce numéro n\'est pas un code-barres valide (8, 12, 13 ou 14 chiffres, contrôle inclus). Vérifiez chaque chiffre.', 'erreur'); return; }
  apresCode(code);
};
ACTIONS['scan-manuel'] = () => ouvrirProposition({ libelle: '', marque: '', confiance: 0, source: 'Choix manuel' });

ACTIONS['scan-refuser'] = () => {
  D.refuserProposition(S.scan.propositionId);
  S.scan = { etape: 'choix' };
  toast('Proposition refusée : rien n\'a été ajouté.');
  render();
};
ACTIONS['scan-confirmer'] = () => {
  const sc = S.scan;
  if (!sc.ingredientId) throw new Error('Choisissez l\'ingrédient correspondant.');
  const unite = D.unites().find((u) => u.id === sc.uniteId);
  const q = parseQuantite(sc.qteTexte);
  if (!q) throw new Error('Saisissez la quantité (par exemple 500).');
  const base = versBase(q, unite);
  if (base < 1) throw new Error('Quantité trop petite pour cette unité.');
  D.confirmerEtCreerLot({
    propositionId: sc.propositionId, ingredientId: sc.ingredientId, ingredientPropose: sc.ingredientPropose, code: sc.code,
    libelle: sc.libelle, marque: sc.marque, quantiteBase: base, uniteId: unite.id, emplacementId: sc.empId, dateLimite: sc.dlc,
  });
  S.ouverts.add(sc.ingredientId);
  S.scan = null;
  toast('Ajouté au stock.');
  render();
};
