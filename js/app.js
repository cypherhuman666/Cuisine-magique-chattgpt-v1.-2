// Point d'entrée : démarrage, routage par onglets, délégation d'événements.
import * as D from './data.js';
import * as P from './persistance.js';
import { demarrer } from './demarrage.js';
import { S, ACTIONS, BIND, definirRafraichir } from './etat.js';
import { esc, toast, messageErreur } from './ui.js';
import { vueInventaire } from './vue-inventaire.js';
import { vueScan, apresRenduScan } from './vue-scan.js';
import { vuePhoto, apresRenduPhoto, fermerPhoto } from './vue-photo.js';
import { vueRecettes } from './vue-recettes.js';
import { vueCuisine, dessinerMinuteurs, veille } from './vue-cuisine.js';
import { vueProfil, brancherProfil, appliquerApparence, sauvegardeConseillee } from './vue-profil.js';
import { SLOTS, checkModelsStatus, installerModele, importerModeleDisponible, importerModeleDepuisFichiers,
  runSequentialCheck, annulerTestModele, ecouterProgressionInstallation, ecouterProgressionTest } from './ia-adaptateur.js';

const ICONES = {
  inventaire: '<path d="M4 7l8-4 8 4v10l-8 4-8-4z"/><path d="M4 7l8 4 8-4M12 11v10"/>',
  recettes: '<path d="M5 4h11a3 3 0 013 3v13H8a3 3 0 01-3-3z"/><path d="M5 17a3 3 0 013-3h11"/>',
  cuisiner: '<path d="M6 10h12v6a4 4 0 01-4 4h-4a4 4 0 01-4-4z"/><path d="M8 10a4 4 0 118 0M12 6V3"/>',
  profil: '<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0116 0"/>',
};
const ONGLETS = [['inventaire', 'Inventaire'], ['recettes', 'Recettes'], ['cuisiner', 'Cuisiner'], ['profil', 'Profil']];

const racine = document.getElementById('vue');
const CLE_IA_INSTALLATION_TERMINEE = 'cm:ia-installation-terminee';
let jeton = 0;
let ecouteProgressionIA = null;
let chronoInstallationIA = null;

async function dessiner() {
  const mon = ++jeton;
  const actif = document.activeElement;
  const lien = actif?.dataset?.bind && actif.tagName === 'INPUT' ? { bind: actif.dataset.bind, debut: actif.selectionStart, fin: actif.selectionEnd } : null;
  if (!D.ctx.userId) { racine.innerHTML = vueAccueil(); majNavigation(false); return; }
  if (S.onboardingIA) {
    try {
      const status = await checkModelsStatus();
      if (status?.ready) {
        S.onboardingIA = false;
        localStorage.removeItem(CLE_IA_INSTALLATION_TERMINEE);
      }
      else {
        racine.innerHTML = vueOnboarding(status);
        majNavigation(true);
        return;
      }
    } catch (e) {
      racine.innerHTML = vueOnboarding(null, messageErreur(e));
      majNavigation(true);
      return;
    }
  }
  let html;
  try {
    html = S.onglet === 'inventaire' ? (S.photo ? vuePhoto() : S.scan ? vueScan() : vueInventaire())
      : S.onglet === 'recettes' ? vueRecettes()
      : S.onglet === 'cuisiner' ? vueCuisine()
      : await vueProfil();
  } catch (e) { html = `<section class="ecran"><div class="bandeau danger" role="alert">Erreur d'affichage : ${esc(messageErreur(e))}</div></section>`; console.error(e); }
  if (mon !== jeton) return;
  const rappel = sauvegardeConseillee() && S.onglet !== 'profil'
    ? '<div class="bandeau" role="note">Vous n\'avez pas de sauvegarde récente. <button class="btn petit" data-act="aller-profil">Sauvegarder</button></div>' : '';
  racine.innerHTML = rappel + html;
  if (S.onglet !== 'cuisiner') veille(false);
  apresRenduScan();
  apresRenduPhoto();
  majNavigation(true);
  if (S.onglet === 'profil') brancherProfil();
  if (lien) {
    const el = racine.querySelector(`[data-bind="${lien.bind}"]`);
    if (el) { el.focus(); try { el.setSelectionRange(lien.debut, lien.fin); } catch { /* type sans sélection */ } }
  }
  dessinerMinuteurs();
}
definirRafraichir(dessiner);

function majNavigation(visible) {
  const nav = document.getElementById('onglets');
  nav.hidden = !visible;
  nav.innerHTML = ONGLETS.map(([k, l]) => `<button class="onglet" data-act="onglet" data-k="${k}" ${S.onglet === k ? 'aria-current="page"' : ''}>
    <svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONES[k]}</svg><span>${l}</span></button>`).join('');
}

function vueAccueil() {
  return `<section class="ecran accueil"><h1>Bienvenue dans Cuisine Magique</h1>
    <p>Votre stock, vos recettes et votre cuisine guidée, sur votre appareil. Aucun compte n'est nécessaire et rien ne quitte votre téléphone.</p>
    <label>Comment vous appelez-vous ?<input id="onb-pseudo" autocomplete="nickname" required></label>
    <label>Nom de votre foyer<input id="onb-foyer" value="Maison" required></label>
    <button class="btn primaire grand" data-act="onb-valider">Commencer</button></section>`;
}

function vueOnboarding(status, error = '') {
  const slots = status?.slots ?? {};
  const libre = S.iaModeInstallation === 'libre';
  const selection = Object.entries(SLOTS).filter(([slot]) => !libre || S.iaSelectionInstallation[slot]);
  const selectionPrete = selection.every(([slot, info]) => slots[info.id]?.ready);
  return `<section class="ecran accueil"><h1>Bienvenue, ${esc(D.profil()?.pseudonyme ?? '')}</h1>
    <h2>Préparer vos IA locales</h2>
    <p>Les modèles sont téléchargés dans l’espace privé de l’application et leurs fichiers sont vérifiés. L’installation recommandée configure les deux IA nécessaires à l’analyse photo, soit environ 7,4 Go.</p>
    ${error ? `<div class="bandeau danger" role="alert">${esc(error)}</div>` : ''}
    <div class="segments" role="group" aria-label="Mode d’installation des IA">
      <button class="segment ${!libre ? 'actif' : ''}" data-act="onb-ia-mode" data-mode="recommandee" aria-pressed="${!libre}" ${S.iaInstallationEnCours ? 'disabled' : ''}>Recommandée · les deux IA</button>
      <button class="segment ${libre ? 'actif' : ''}" data-act="onb-ia-mode" data-mode="libre" aria-pressed="${libre}" ${S.iaInstallationEnCours ? 'disabled' : ''}>Choix libre</button>
    </div>
    ${Object.entries(SLOTS).map(([slot, info]) => {
      const model = slots[info.id];
      const inclus = !libre || S.iaSelectionInstallation[slot];
      return `<article class="carte pad"><label class="case"><input type="checkbox" data-bind="onbia.${slot}" ${inclus ? 'checked' : ''} ${libre && !S.iaInstallationEnCours ? '' : 'disabled'}>${esc(info.nom)} · ${esc(info.taille)}</label>
        <p>${model?.ready ? '<span class="ok">Installé et testé</span>' : model?.installed ? '<span class="ok">Fichiers vérifiés, test à effectuer</span>' : '<strong>Non installé</strong>'}</p>
        <div class="actions-lot">
          ${importerModeleDisponible() ? `<button class="btn petit" data-act="onb-ia-importer" data-slot="${slot}" ${S.iaInstallationEnCours ? 'disabled' : ''}>Importer les fichiers existants</button>` : ''}
        </div></article>`;
    }).join('')}
    <p class="aide">Pour l’analyse photo, les deux modèles sont requis : MiniCPM-V lit l’image et Gemma structure les produits. Les autres fonctions restent disponibles sans IA. Chaque modèle est testé séparément ; ils ne sont jamais chargés ensemble.</p>
    ${S.iaInstallationEnCours ? `<div class="progression-ia" role="status" aria-live="polite"><span class="spinner" aria-hidden="true"></span><span>${esc(S.iaProgressionInstallation)} · ${S.iaTempsEcoule}s écoulées</span></div>` : `<p class="meta" aria-live="polite">${esc(S.iaProgressionInstallation)}</p>`}
    ${/Test natif|Étape (?:vérification|chargement|génération|test vision)|Annulation native/.test(S.iaProgressionInstallation) ? '<button class="btn" data-act="onb-ia-annuler-test">Annuler le test natif</button>' : ''}
    <div class="actions-bas">
      <button class="btn primaire grand" data-act="onb-ia-installer-selection" ${selection.length && !S.iaInstallationEnCours ? '' : 'disabled'}>Installer et tester la sélection (${selection.length})</button>
      <button class="btn grand" data-act="onb-ia-terminer" ${selectionPrete && !S.iaInstallationEnCours ? '' : 'disabled'}>Continuer vers Cuisine Magique</button>
    </div>
    <button class="btn" data-act="onb-ia-passer">Passer cette étape et configurer plus tard dans Profil</button>
  </section>`;
}

ACTIONS.onglet = (el) => {
  if (S.photo) fermerPhoto();
  S.scan = null;
  S.onglet = el.dataset.k;
  if (S.onboardingIA) {
    S.onboardingIA = false;
    localStorage.setItem(CLE_IA_INSTALLATION_TERMINEE, '1');
  }
  dessiner();
  window.scrollTo(0, 0);
};
ACTIONS['aller-profil'] = () => { S.onglet = 'profil'; dessiner(); };
ACTIONS['onb-valider'] = async () => {
  const pseudo = document.getElementById('onb-pseudo').value.trim();
  const foyer = document.getElementById('onb-foyer').value.trim();
  if (!pseudo || !foyer) { toast('Renseignez votre nom et celui du foyer.', 'erreur'); return; }
  const base = await (await fetch('data/ingredients-base.json')).json();
  D.creerProfil({ pseudonyme: pseudo, foyerNom: foyer, ingredientsBase: base });
  await P.sauvegarderMaintenant();
  P.demanderPersistance();
  if (globalThis.Capacitor?.isNativePlatform?.()) S.onboardingIA = true;
  toast(S.onboardingIA ? 'Votre profil est prêt. Configurons les IA locales.' : 'Votre espace est prêt.');
  dessiner();
};

function suivreProgressionInstallationIA() {
  if (ecouteProgressionIA) return;
  ecouteProgressionIA = ecouterProgressionInstallation((progression) => {
    const format = (octets) => octets >= 1073741824 ? `${(octets / 1073741824).toFixed(2)} Gio` : `${(octets / 1048576).toFixed(0)} Mio`;
    const total = progression.totalBytes > 0 ? format(progression.totalBytes) : 'taille inconnue';
    S.iaProgressionInstallation = `${progression.fileName} : ${format(progression.receivedBytes)} / ${total}`;
    dessiner();
  });
}

async function testerModeleAvecProgression(slot, info) {
  const listener = await ecouterProgressionTest((update) => {
    if (update.slot !== info.id) return;
    const labels = { files: 'vérification des fichiers', engine: 'chargement du moteur', text: 'génération textuelle', vision: 'test vision multimodale' };
    S.iaProgressionInstallation = update.state === 'running'
      ? `Étape ${labels[update.stage] ?? update.stage} · ${info.nom}…`
      : `Étape ${labels[update.stage] ?? update.stage} ${{ passed: 'réussie', skipped: 'ignorée', failed: 'échouée' }[update.state] ?? update.state} · ${info.nom}${update.detail ? ` : ${update.detail}` : ''}`;
    dessiner();
  });
  let timedOut = false;
  const timeout = setTimeout(() => {
    timedOut = true;
    S.iaProgressionInstallation = `Annulation native demandée pour ${info.nom} après 10 minutes…`;
    dessiner();
    annulerTestModele().catch((error) => console.error('Échec de la demande d’annulation du test :', error));
  }, 10 * 60 * 1000);
  try {
    const result = await runSequentialCheck(slot);
    if (timedOut) throw new Error(`Le test natif de ${info.nom} a dépassé 10 minutes et son annulation a été demandée.`);
    return result;
  } finally {
    clearTimeout(timeout);
    await listener?.remove?.();
  }
}

ACTIONS['onb-ia-mode'] = (el) => {
  S.iaModeInstallation = el.dataset.mode === 'libre' ? 'libre' : 'recommandee';
  dessiner();
};
BIND.onbia = (el, slot) => {
  if (Object.hasOwn(S.iaSelectionInstallation, slot)) S.iaSelectionInstallation[slot] = el.checked;
  dessiner();
};
ACTIONS['onb-ia-installer-selection'] = async (el) => {
  const selection = Object.entries(SLOTS).filter(([slot]) => S.iaModeInstallation !== 'libre' || S.iaSelectionInstallation[slot]);
  if (!selection.length) return;
  el.disabled = true;
  S.iaInstallationEnCours = true;
  S.iaTempsEcoule = 0;
  S.iaProgressionInstallation = 'Préparation du téléchargement…';
  chronoInstallationIA = setInterval(() => {
    S.iaTempsEcoule += 1;
    const texte = racine.querySelector('.progression-ia span:last-child');
    if (texte) texte.textContent = `${S.iaProgressionInstallation} · ${S.iaTempsEcoule}s écoulées`;
  }, 1000);
  suivreProgressionInstallationIA();
  await dessiner();
  try {
    let status = await checkModelsStatus();
    if (!status?.slots) throw new Error('Le gestionnaire natif des modèles est indisponible.');
    for (const [slot, info] of selection) {
      let modelStatus = status.slots[info.id];
      if (!modelStatus?.installed) {
        await installerModele(slot);
        status = await checkModelsStatus();
        modelStatus = status?.slots?.[info.id];
      }
      if (!modelStatus?.ready) {
        S.iaProgressionInstallation = `Test natif de ${info.nom}…`;
        await dessiner();
        await testerModeleAvecProgression(slot, info);
      }
      status = await checkModelsStatus();
    }
    S.iaProgressionInstallation = '';
    toast('La sélection est installée et testée.');
  } catch (e) {
    S.iaProgressionInstallation = `Test arrêté : ${messageErreur(e)}`;
    toast(messageErreur(e), 'erreur');
  } finally {
    if (chronoInstallationIA) clearInterval(chronoInstallationIA);
    chronoInstallationIA = null;
    S.iaInstallationEnCours = false;
    await dessiner();
  }
};
ACTIONS['onb-ia-importer'] = async (el) => {
  el.disabled = true;
  try {
    const result = await importerModeleDepuisFichiers(el.dataset.slot);
    if (result?.cancelled) return;
    await testerModeleAvecProgression(el.dataset.slot, SLOTS[el.dataset.slot]);
    toast('Les fichiers ont été importés et testés.');
    await dessiner();
  } finally { el.disabled = false; }
};
ACTIONS['onb-ia-annuler-test'] = async () => {
  S.iaProgressionInstallation = 'Annulation native demandée…';
  await dessiner();
  await annulerTestModele();
};
ACTIONS['onb-ia-terminer'] = async () => {
  const status = await checkModelsStatus();
  const selection = Object.entries(SLOTS).filter(([slot]) => S.iaModeInstallation !== 'libre' || S.iaSelectionInstallation[slot]);
  if (selection.some(([, info]) => !status?.slots?.[info.id]?.ready)) {
    throw new Error('Installez et testez les IA sélectionnées, ou passez cette étape pour continuer sans IA.');
  }
  S.onboardingIA = false;
  if (status?.ready) localStorage.removeItem(CLE_IA_INSTALLATION_TERMINEE);
  else localStorage.setItem(CLE_IA_INSTALLATION_TERMINEE, '1');
  toast(status?.ready ? 'Les deux IA sont prêtes.' : 'Vous pourrez installer les IA plus tard dans Profil.');
  await dessiner();
};
ACTIONS['onb-ia-passer'] = async () => {
  S.onboardingIA = false;
  localStorage.setItem(CLE_IA_INSTALLATION_TERMINEE, '1');
  toast('Configuration IA reportée. Vous pourrez la reprendre dans Profil.');
  await dessiner();
};

BIND.inv = (el) => { S.recherche = el.value; dessiner(); };

/* délégation d'événements */
document.addEventListener('click', async (ev) => {
  const el = ev.target.closest('[data-act]');
  if (!el || el.disabled) return;
  const fn = ACTIONS[el.dataset.act];
  if (!fn) return;
  try { await fn(el, ev); } catch (e) { console.warn(e); toast(messageErreur(e), 'erreur'); } // erreurs de saisie ou de règles : message à l'écran
});
function lier(ev) {
  const el = ev.target.closest('[data-bind]');
  if (!el) return;
  const [ns, ...reste] = el.dataset.bind.split('.');
  try { BIND[ns]?.(el, reste.join('.')); } catch (e) { console.error(e); toast(messageErreur(e), 'erreur'); }
}
document.addEventListener('input', (ev) => { if (!['SELECT'].includes(ev.target.tagName) && ev.target.type !== 'checkbox') lier(ev); });
document.addEventListener('change', (ev) => { if (ev.target.tagName === 'SELECT' || ev.target.type === 'checkbox') lier(ev); });

/* état de l'application */
function majStatut() {
  const e = P.etatPersistance();
  const el = document.getElementById('statut');
  const hors = !navigator.onLine;
  el.innerHTML = `${hors ? '<span class="puce">Hors ligne</span>' : ''}<span class="puce ${e.erreur ? 'alerte' : ''}">${e.erreur ? 'Erreur d\'enregistrement' : e.enAttente ? 'Enregistrement…' : 'Enregistré'}</span>`;
}
P.surEtat(majStatut);
addEventListener('online', majStatut);
addEventListener('offline', majStatut);
addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); S.installation = e; });
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && S.onglet === 'cuisiner') dessiner(); });

async function boot() {
  appliquerApparence();
  majStatut();
  try {
    const int = await demarrer();
    D.chargerContexte();
    if (!int.ok) toast('Attention : la vérification d\'intégrité a signalé un problème. Voir Profil.', 'erreur');
    if (D.ctx.userId && globalThis.Capacitor?.isNativePlatform?.()) {
      try {
        const modelStatus = await checkModelsStatus();
        S.onboardingIA = !modelStatus?.ready && localStorage.getItem(CLE_IA_INSTALLATION_TERMINEE) !== '1';
        if (modelStatus?.ready) localStorage.removeItem(CLE_IA_INSTALLATION_TERMINEE);
      } catch (error) {
        console.error('Diagnostic du pont IA natif :', error);
        S.onboardingIA = true;
      }
    }
    if (D.ctx.userId) P.demanderPersistance();
    await dessiner();
    majStatut();
    if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
  } catch (e) {
    console.error(e);
    racine.innerHTML = `<section class="ecran"><div class="bandeau danger" role="alert"><strong>Démarrage impossible.</strong><br>${esc(e.message)}</div>
      <p class="aide">Vos données ne sont pas modifiées. Rechargez la page ; si le problème persiste, signalez-le avec ce message.</p></section>`;
  }
}
boot();
