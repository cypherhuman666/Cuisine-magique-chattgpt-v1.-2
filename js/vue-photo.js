// Photographier un placard : photos -> consentement -> analyse par l'IA -> revue -> confirmation humaine -> stock.
import * as D from './data.js';
import { S, ACTIONS, BIND, render } from './etat.js';
import { esc, options, toast, UNITE_DEFAUT, dialogue } from './ui.js';
import { analyserInventaireLocal, SLOTS } from './ia-adaptateur.js';
import { UNITE_ID } from './ia-photo.js';
import { proposerIngredient, libelleConfiance, parseQuantite, versBase } from './rules.js';
import { instantsVideo, signatureVisuelle, imagesAssezDifferentes } from './capture-visuelle.js';

const MAX_PHOTOS = 8;
let abandon = null;
let fluxCamera = null;

function arreterCamera() { fluxCamera?.getTracks?.().forEach((t) => t.stop()); fluxCamera = null; }
function libererImages() { (S.photo?.images ?? []).forEach((im) => URL.revokeObjectURL(im.url)); arreterCamera(); }
export function fermerPhoto() { abandon?.abort(); libererImages(); S.photo = null; }
export function ouvrirPhoto() { const emps = D.emplacements(); S.photo = { etape: 'choix', mode: 'photo', images: [], empId: emps.find((e) => e.type === 'placard')?.id ?? emps[0]?.id ?? '', lignes: [], absents: [] }; render(); }

/* ------------------------------------- vues ------------------------------------- */
export function vuePhoto() {
  const p = S.photo;
  const retour = '<div class="barre"><button class="btn" data-act="photo-retour">‹ Inventaire</button></div>';
  if (p.etape === 'analyse') {
    return `<section class="ecran">${retour}<h1>Analyse en cours…</h1>
      <div class="vignettes">${p.images.map((im) => `<img src="${im.url}" alt="">`).join('')}</div>
      <p class="aide">L'IA examine vos photos. Cela prend en général quelques secondes.</p>
      <button class="btn" data-act="photo-annuler">Annuler l'analyse</button></section>`;
  }
  if (p.etape === 'revue') return vueRevue(p, retour);
  const emps = D.emplacements();
  const runtimePresent = !!globalThis.CuisineMagiqueLocalAI;
  const modes = `<div class="actions-lot capture-modes">
    <button class="btn ${p.mode === 'photo' ? 'primaire' : ''}" data-act="photo-mode" data-mode="photo">Photo</button>
    <button class="btn ${p.mode === 'video' ? 'primaire' : ''}" data-act="photo-mode" data-mode="video">Mini-vidéo</button>
    <button class="btn ${p.mode === 'live' ? 'primaire' : ''}" data-act="photo-mode" data-mode="live">Caméra en direct</button>
  </div>`;
  const apercuLive = p.mode === 'live' ? `<div class="carte pad live-capture">
    <video id="photo-live-video" autoplay muted playsinline aria-label="Aperçu de la caméra"></video>
    <div class="actions-lot">${fluxCamera ? '<button class="btn primaire" data-act="photo-live-capture">Capturer cette vue</button><button class="btn" data-act="photo-live-arreter">Arrêter la caméra</button>' : '<button class="btn primaire" data-act="photo-live-demarrer">Démarrer la caméra</button>'}</div>
    <p class="aide">Déplacez les produits pour montrer ce qui se trouve derrière. Capturez les vues utiles. L’analyse IA ne tourne pas en continu.</p>
  </div>` : '';
  const entree = p.mode === 'photo'
    ? `<label class="btn grand ${p.images.length ? '' : 'primaire'} fichier">${p.images.length ? 'Ajouter des photos' : 'Prendre ou choisir des photos'}<input type="file" id="photo-fichiers" accept="image/*" capture="environment" multiple hidden></label>`
    : p.mode === 'video'
      ? `<label class="btn grand primaire fichier">Choisir / filmer une mini-vidéo<input type="file" id="photo-video-fichier" accept="video/*" capture="environment" hidden></label><p class="aide">Une vidéo courte suffit. L’application en extrait jusqu’à 8 vues différentes, puis libère le fichier vidéo temporaire.</p>`
      : apercuLive;
  return `<section class="ecran">${retour}<h1>Inventorier une zone</h1>
    <p class="aide">Choisissez précisément la zone avant toute capture. Les médias et l’analyse restent sur cet appareil. Aucune API, aucun cloud.</p>
    <label>Zone photographiée<select data-bind="photo.empId" required>${options(emps, 'id', (e) => `${e.parent_nom ? e.parent_nom + ' / ' : ''}${e.nom}`, p.empId)}</select></label>
    ${modes}
    ${p.erreur ? `<div class="bandeau danger" role="alert">${esc(p.erreur)}</div>` : ''}
    ${p.images.length ? `<div class="vignettes">${p.images.map((im, i) => `<figure><img src="${im.url}" alt="Vue ${i + 1}"><button class="btn petit danger" data-act="photo-retirer" data-i="${i}">Retirer</button></figure>`).join('')}</div>` : ''}
    <div class="actions-bas">${p.images.length < MAX_PHOTOS && p.mode !== 'live' ? entree : p.mode === 'live' ? '' : '<p class="aide">Maximum atteint (8 vues).</p>'}</div>
    ${p.images.length ? `<div class="carte pad"><h2>Analyse locale</h2><p>IA 1 : ${esc(SLOTS.vision.nom)}. IA 2 : ${esc(SLOTS.analyse.nom)}. Elles seront chargées l’une après l’autre, jamais ensemble. ${runtimePresent ? 'Moteur local détecté.' : 'Le moteur d’exécution des modèles n’est pas encore fourni par cette PWA : l’interface est prête, mais l’analyse réelle attend le runtime local compatible.'}</p>
      <button class="btn primaire grand" data-act="photo-analyser">Analyser ${p.images.length} vue${p.images.length > 1 ? 's' : ''} sur cet appareil</button></div>` : ''}
  </section>`;
}

function vueRevue(p, retour) {
  const ings = D.ingredients();
  const unites = D.unites();
  const emps = D.emplacements();
  const nb = p.lignes.filter((l) => l.inclus).length;
  return `<section class="ecran">${retour}<h1>Ce que l'IA a vu</h1>
    ${p.lignes.length ? `<p class="aide">${p.lignes.length} article${p.lignes.length > 1 ? 's' : ''} proposé${p.lignes.length > 1 ? 's' : ''}. Décochez ce qui est faux, corrigez l'ingrédient et précisez les quantités. Les propositions peu sûres sont décochées par défaut.</p>
      <p class="meta">Zone photographiée : <strong>${esc(emps.find((e) => e.id === p.empId)?.nom ?? 'Zone inconnue')}</strong></p>
      <div class="actions-lot"><button class="btn petit" data-act="photo-tout" data-v="1">Tout cocher</button><button class="btn petit" data-act="photo-tout" data-v="0">Tout décocher</button></div>
      <div class="liste">${p.lignes.map((l, i) => {
        const ing = ings.find((x) => x.id === l.ingredientId);
        const nouveau = l.ingredientId === '__nouveau__';
        const us = nouveau ? unites : ing ? unites.filter((u) => u.dimension === ing.dimension_base) : [];
        return `<article class="carte pad ${l.inclus ? '' : 'inactive'}">
          <label class="case"><input type="checkbox" ${l.inclus ? 'checked' : ''} data-bind="photo.l.${i}.inclus"> <strong>${esc(l.libelle)}</strong></label>
          <p class="meta"><span class="puce">${Math.round(l.confiance / 10)} % · ${esc(libelleConfiance(l.confiance))}</span>${l.remarque ? ` ${esc(l.remarque)}` : ''}</p>
          <label>Ingrédient<select data-bind="photo.l.${i}.ingredientId"><option value="" ${l.ingredientId ? '' : 'selected'}>— choisir —</option>${options(ings, 'id', (x) => x.nom_normalise, l.ingredientId)}<option value="__nouveau__" ${nouveau ? 'selected' : ''}>+ Nouvel ingrédient</option></select></label>
          ${nouveau ? `<label>Nom du nouvel ingrédient<input value="${esc(l.nomNouveau)}" data-bind="photo.l.${i}.nomNouveau"></label>` : ''}
          ${l.ingredientId ? `<div class="duo"><label>Quantité<input inputmode="decimal" value="${esc(l.qte)}" placeholder="à préciser" data-bind="photo.l.${i}.qte"></label>
            <label>Unité<select data-bind="photo.l.${i}.uniteId">${options(us, 'id', (u) => u.symbole, l.uniteId)}</select></label></div>` : ''}
        </article>`;
      }).join('')}</div>`
      : '<div class="vide"><p><strong>Aucun produit reconnu.</strong></p><p>Essayez une photo plus nette ou plus proche, ou une étagère à la fois.</p></div>'}
    ${p.absents?.length ? `<section class="carte pad"><h2>Produits non retrouvés sur la photo</h2><p class="aide">Aucune suppression n'est automatique. Pour chaque produit, vérifiez s'il est toujours présent, épuisé ou déplacé.</p>${p.absents.map((a) => `<article class="lot"><p><strong>${esc(a.nom)}</strong> · ${esc(String(a.quantite_base))} en unité de base</p><div class="actions-lot">
        <button class="btn petit" data-act="photo-absent-present" data-lot="${esc(a.lot_id)}">Toujours présent</button>
        <button class="btn petit" data-act="photo-absent-epuise" data-lot="${esc(a.lot_id)}">Épuisé</button>
        <button class="btn petit" data-act="photo-absent-deplace" data-lot="${esc(a.lot_id)}">Déplacé</button></div></article>`).join('')}</section>` : ''}
    <div class="barre-fixe"><button class="btn danger" data-act="photo-refuser-tout">Tout refuser</button>
      ${p.lignes.length ? `<button class="btn primaire" data-act="photo-confirmer">Confirmer la sélection (${nb})</button>` : ''}</div>
  </section>`;
}

/* ---------------------------- photos : réduction avant envoi ---------------------------- */
async function preparerImage(fichier) {
  const bmp = await createImageBitmap(fichier);
  const ratio = Math.min(1, 1568 / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(bmp.width * ratio));
  c.height = Math.max(1, Math.round(bmp.height * ratio));
  c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
  bmp.close?.();
  const blob = await new Promise((ok) => c.toBlob(ok, 'image/jpeg', 0.85));
  return { url: URL.createObjectURL(blob), blob };
}

export function apresRenduPhoto() {
  const p = S.photo;
  if (!p) return;
  const videoLive = document.getElementById('photo-live-video');
  if (videoLive) {
    videoLive.setAttribute('playsinline', '');
    videoLive.setAttribute('autoplay', '');
    videoLive.muted = true;
    if (fluxCamera && videoLive.srcObject !== fluxCamera) {
      const stream = fluxCamera;
      videoLive.srcObject = stream;
      videoLive.play().catch((e) => {
        if (fluxCamera !== stream) return;
        console.error('Erreur de lecture du flux caméra :', e);
        arreterCamera();
        if (S.photo) {
          S.photo.erreur = 'Impossible d’afficher l’aperçu caméra. Vérifiez les autorisations du navigateur, puis réessayez.';
          render();
        }
      });
    }
  }
  const input = document.getElementById('photo-fichiers');
  if (input) input.onchange = async () => {
    const fichiers = [...input.files].slice(0, MAX_PHOTOS - p.images.length);
    try { for (const f of fichiers) p.images.push(await preparerImage(f)); p.erreur = null; }
    catch { p.erreur = 'Une photo n\'a pas pu être lue. Essayez-en une autre.'; }
    render();
  };
  const videoInput = document.getElementById('photo-video-fichier');
  if (videoInput) videoInput.onchange = async () => {
    const fichier = videoInput.files?.[0];
    if (!fichier) return;
    try {
      p.erreur = null;
      const vues = await extraireVuesVideo(fichier);
      p.images = [...p.images, ...vues].slice(0, MAX_PHOTOS);
      p.mode = 'video';
      if (!p.images.length) throw new Error('Aucune vue exploitable n’a été extraite de cette vidéo.');
    } catch (e) { p.erreur = e.message || 'Impossible de lire cette vidéo sur cet appareil.'; }
    render();
  };
}

async function extraireVuesVideo(fichier) {
  if (!fichier.type.startsWith('video/')) throw new Error('Sélectionnez un fichier vidéo.');
  const url = URL.createObjectURL(fichier);
  const video = document.createElement('video');
  video.preload = 'metadata'; video.muted = true; video.playsInline = true;
  video.setAttribute('playsinline', '');
  video.src = url;
  try {
    await new Promise((ok, ko) => { video.onloadedmetadata = ok; video.onerror = () => ko(new Error('Format vidéo non pris en charge par ce navigateur.')); });
    const temps = instantsVideo(video.duration, MAX_PHOTOS, Math.max(1.5, video.duration / MAX_PHOTOS));
    const canvas = document.createElement('canvas');
    const ratio = Math.min(1, 1280 / Math.max(video.videoWidth, video.videoHeight));
    canvas.width = Math.max(1, Math.round(video.videoWidth * ratio)); canvas.height = Math.max(1, Math.round(video.videoHeight * ratio));
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    const vues = []; let precedente = null;
    for (const t of temps) {
      video.currentTime = t;
      await new Promise((ok, ko) => { video.onseeked = ok; video.onerror = () => ko(new Error('Erreur pendant la lecture de la vidéo.')); });
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      const mini = document.createElement('canvas'); mini.width = 8; mini.height = 8;
      const miniCtx = mini.getContext('2d', { willReadFrequently: true }); miniCtx.drawImage(canvas, 0, 0, 8, 8);
      const sig = signatureVisuelle(miniCtx.getImageData(0, 0, 8, 8));
      if (precedente && !imagesAssezDifferentes(precedente, sig)) continue;
      const blob = await new Promise((ok) => canvas.toBlob(ok, 'image/jpeg', 0.84));
      if (!blob) continue;
      vues.push({ blob, url: URL.createObjectURL(blob), seconde: t }); precedente = sig;
    }
    return vues;
  } finally { video.pause(); video.removeAttribute('src'); video.load(); URL.revokeObjectURL(url); }
}

/* ------------------------------------ analyse ------------------------------------ */
function construireLignes(articles) {
  const ings = D.ingredients();
  const parNom = new Map(ings.map((i) => [i.nom_normalise.toLowerCase(), i]));
  const lignes = articles.map((a) => {
    let ing = a.ingredient_connu ? parNom.get(a.ingredient_connu.toLowerCase()) : null;
    let confiance = a.confiance_pm;
    if (!ing) {
      const [m] = proposerIngredient(a.nom, ings, 1);
      if (m) { ing = ings.find((i) => i.id === m.ingredient_id); confiance = Math.min(confiance, m.confiance_pm); }
    }
    return { libelle: a.nom, remarque: a.remarque, confiance, ingredientId: ing?.id ?? '', ingredientPropose: ing?.id ?? null, produitId: a.produit_id ?? null, quantiteIA: a.quantite, texteEtiquette: a.texteEtiquette, dateLimiteLue: a.dateLimiteLue, nomNouveau: a.nom.toLowerCase() };
  });
  const { ids } = D.creerPropositionsPhoto(lignes.map((l) => ({ libelle: l.libelle, ingredientId: l.ingredientPropose, produitId: l.produitId, confiance: l.confiance, quantite: l.quantiteIA, texteEtiquette: l.texteEtiquette, dateLimiteLue: l.dateLimiteLue })), S.photo.empId);
  lignes.forEach((l, i) => {
    l.propositionId = ids[i];
    l.inclus = l.confiance >= 700 && !!l.ingredientId;
    initialiserQuantite(l, ings);
  });
  return lignes;
}

function initialiserQuantite(l, ings = D.ingredients()) {
  const ing = ings.find((i) => i.id === l.ingredientId);
  const q = l.quantiteIA;
  const dim = ing?.dimension_base ?? (l.ingredientId === '__nouveau__' ? null : undefined);
  const unites = D.unites();
  const uq = q ? unites.find((u) => u.id === UNITE_ID[q.unite]) : null;
  if (ing) {
    if (uq && uq.dimension === ing.dimension_base) { l.qte = String(q.valeur).replace('.', ','); l.uniteId = uq.id; }
    else { l.qte = ing.dimension_base === 'compte' ? '1' : ''; l.uniteId = UNITE_DEFAUT[ing.dimension_base]; }
  } else if (l.ingredientId === '__nouveau__') {
    l.qte = q ? String(q.valeur).replace('.', ',') : '1';
    l.uniteId = uq ? uq.id : 'unite-piece';
  } else { l.qte = ''; l.uniteId = ''; }
  void dim;
}

BIND.photo = (el, chemin) => {
  const p = S.photo;
  if (chemin === 'empId') { p.empId = el.value; return; }
  const [, i, champ] = chemin.split('.');
  const l = p.lignes[Number(i)];
  if (champ === 'inclus') { l.inclus = el.checked; render(); return; }
  l[champ] = el.value;
  if (champ === 'ingredientId') { initialiserQuantite(l); if (l.ingredientId) l.inclus = true; render(); }
};

ACTIONS['photo-mode'] = (el) => { if (S.photo.mode !== el.dataset.mode) { arreterCamera(); S.photo.mode = el.dataset.mode; S.photo.erreur = null; render(); } };
ACTIONS['photo-live-demarrer'] = async () => {
  if (!navigator.mediaDevices?.getUserMedia) throw new Error('La caméra en direct n’est pas disponible. Ouvrez l’application en HTTPS dans un navigateur compatible.');
  try { fluxCamera = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 } }, audio: false }); S.photo.erreur = null; }
  catch (e) { throw new Error(e.name === 'NotAllowedError' ? 'Autorisez l’accès à la caméra dans le navigateur.' : 'Impossible de démarrer la caméra. Vérifiez qu’elle n’est pas utilisée ailleurs.'); }
  render();
};
ACTIONS['photo-live-capture'] = async () => {
  const video = document.getElementById('photo-live-video');
  if (!video || !video.videoWidth) throw new Error('La caméra n’est pas encore prête.');
  if (S.photo.images.length >= MAX_PHOTOS) throw new Error('Maximum de 8 vues atteint.');
  const canvas = document.createElement('canvas'); const ratio = Math.min(1, 1568 / Math.max(video.videoWidth, video.videoHeight));
  canvas.width = Math.round(video.videoWidth * ratio); canvas.height = Math.round(video.videoHeight * ratio);
  canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height);
  const blob = await new Promise((ok) => canvas.toBlob(ok, 'image/jpeg', 0.85));
  if (!blob) throw new Error('La capture a échoué.');
  S.photo.images.push({ blob, url: URL.createObjectURL(blob) }); render();
};
ACTIONS['photo-live-arreter'] = () => { arreterCamera(); render(); };

ACTIONS['photo-ouvrir'] = () => ouvrirPhoto();
ACTIONS['photo-retour'] = () => { fermerPhoto(); render(); };
ACTIONS['photo-annuler'] = () => { abandon?.abort(); };
ACTIONS['photo-retirer'] = (el) => { const [im] = S.photo.images.splice(Number(el.dataset.i), 1); URL.revokeObjectURL(im.url); render(); };
ACTIONS['photo-config'] = () => { fermerPhoto(); S.onglet = 'profil'; render(); };
ACTIONS['photo-tout'] = (el) => { S.photo.lignes.forEach((l) => { l.inclus = el.dataset.v === '1' && !!l.ingredientId; }); render(); };

ACTIONS['photo-analyser'] = async () => {
  const p = S.photo;
  if (!p.empId) throw new Error('Choisissez une zone de stockage.');
  p.etape = 'analyse'; p.erreur = null; abandon = new AbortController(); render();
  try {
    const resultat = await analyserInventaireLocal({
      images: p.images.map((x) => x.blob), emplacementId: p.empId,
      stock: D.stockZone(p.empId), ingredients: D.ingredients(), signal: abandon.signal,
      onEtape: (etape) => { p.sousEtape = etape; },
    });
    if (S.photo !== p) return;
    p.lignes = construireLignes(resultat.articles);
    p.absents = D.absentsPotentielsPhoto(p.empId, p.lignes.map((l) => l.ingredientId));
    p.etape = 'revue';
  } catch (e) {
    if (S.photo !== p) return;
    p.etape = 'choix'; p.erreur = e.name === 'AbortError' ? 'Analyse annulée.' : e.message;
  }
  render();
};

ACTIONS['photo-refuser-tout'] = () => {
  const p = S.photo;
  if (p.lignes?.length) D.confirmerSelectionPhoto({ lignes: p.lignes.map((l) => ({ propositionId: l.propositionId, inclus: false })), emplacementId: p.empId });
  fermerPhoto();
  toast('Rien n\'a été ajouté.');
  render();
};

ACTIONS['photo-confirmer'] = () => {
  const p = S.photo;
  const unites = D.unites();
  const ings = D.ingredients();
  const lignes = p.lignes.map((l) => {
    if (!l.inclus) return { propositionId: l.propositionId, inclus: false };
    if (!l.ingredientId) throw new Error(`« ${l.libelle} » : choisissez l'ingrédient, ou décochez la ligne.`);
    const nouveau = l.ingredientId === '__nouveau__';
    if (nouveau && !l.nomNouveau.trim()) throw new Error(`« ${l.libelle} » : donnez un nom au nouvel ingrédient.`);
    const q = parseQuantite(l.qte);
    if (!q) throw new Error(`« ${l.libelle} » : précisez la quantité, ou décochez la ligne.`);
    const unite = unites.find((u) => u.id === l.uniteId);
    const base = versBase(q, unite);
    if (base < 1) throw new Error(`« ${l.libelle} » : quantité trop petite.`);
    return {
      propositionId: l.propositionId, inclus: true, ingredientId: nouveau ? null : l.ingredientId, produitId: l.produitId, ingredientPropose: l.ingredientPropose,
      nouvelIngredient: nouveau ? { nom: l.nomNouveau, dimension: unite.dimension } : null, quantiteBase: base, uniteId: unite.id,
    };
  });
  const n = D.confirmerSelectionPhoto({ lignes, emplacementId: p.empId });
  p.lignes.filter((l) => l.inclus && l.ingredientId && l.ingredientId !== '__nouveau__').forEach((l) => S.ouverts.add(l.ingredientId));
  void ings;
  fermerPhoto();
  toast(`${n} produit${n > 1 ? 's ajoutés' : ' ajouté'} au stock.`);
  render();
};

ACTIONS['photo-absent-present'] = (el) => {
  S.photo.absents = S.photo.absents.filter((a) => a.lot_id !== el.dataset.lot);
  render();
};
ACTIONS['photo-absent-epuise'] = (el) => dialogue({
  titre: 'Confirmer que le produit est épuisé ?', bouton: 'Confirmer épuisé',
  corps: '<p>Un comptage à zéro sera ajouté à l’historique. Le lot et ses mouvements ne seront pas supprimés.</p>',
  onSubmit() { D.marquerLotEpuise(el.dataset.lot); S.photo.absents = S.photo.absents.filter((a) => a.lot_id !== el.dataset.lot); toast('Comptage à zéro enregistré.'); render(); },
});
ACTIONS['photo-absent-deplace'] = (el) => {
  const emps = D.emplacements();
  dialogue({ titre: 'Déplacer le produit', bouton: 'Déplacer', corps: `<label>Nouvel emplacement<select name="zone" required>${options(emps, 'id', (e) => `${e.parent_nom ? e.parent_nom + ' / ' : ''}${e.nom}`, S.photo.empId)}</select></label>`,
    onSubmit(fd) { D.deplacerLot(el.dataset.lot, fd.get('zone')); S.photo.absents = S.photo.absents.filter((a) => a.lot_id !== el.dataset.lot); toast('Emplacement mis à jour.'); render(); },
  });
};
