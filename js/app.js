// Point d'entrée : démarrage, routage par onglets, délégation d'événements.
import * as D from './data.js';
import * as P from './persistance.js';
import { demarrer } from './demarrage.js';
import { S, ACTIONS, BIND, ajouterDiagnosticIA, definirRafraichir } from './etat.js';
import { esc, toast, messageErreur } from './ui.js';
import { vueInventaire } from './vue-inventaire.js';
import { vueScan, apresRenduScan } from './vue-scan.js';
import { vuePhoto, apresRenduPhoto, fermerPhoto } from './vue-photo.js';
import { vueRecettes } from './vue-recettes.js';
import { vueCuisine, dessinerMinuteurs, veille } from './vue-cuisine.js';
import { vueProfil, brancherProfil, appliquerApparence, sauvegardeConseillee } from './vue-profil.js';
import { AI_MODELS, AI_PROFILES, ARCHIVED_MODELS, checkModelsStatus, installerModele, importerModeleDisponible, importerModeleDepuisFichiers, runSequentialCheck, cancelSequentialCheck, ecouterProgressionInstallation, profilIA, definirProfilIA, delaiTestIA, definirDelaiTestIA } from './ia-adaptateur.js';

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
let operationIA = 0;

function avecDelai(promise, millisecondes, message, aExpiration) {
  let minuteur;
  const echeance = new Promise((_, rejeter) => {
    minuteur = setTimeout(() => {
      aExpiration?.();
      rejeter(new Error(message));
    }, millisecondes);
  });
  return Promise.race([promise, echeance]).finally(() => clearTimeout(minuteur));
}

async function dessiner() {
  const mon = ++jeton;
  const actif = document.activeElement;
  const lien = actif?.dataset?.bind && actif.tagName === 'INPUT' ? { bind: actif.dataset.bind, debut: actif.selectionStart, fin: actif.selectionEnd } : null;
  if (!D.ctx.userId) { racine.innerHTML = vueAccueil(); majNavigation(false); return; }
  if (S.onboardingIA) {
    try {
      const status = await checkModelsStatus();
      if (status?.slots?.[profilIA().modelId]?.ready) {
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
  nav.innerHTML = ONGLETS.map(([k, l]) => `<button class="onglet" data-act="onglet" data-k="${k}" ${S.onglet === k ? 'aria-current="page"' : ''} ${S.iaInstallationEnCours ? 'disabled' : ''}>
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
  const selectedProfile = profilIA();
  const selectedModel = Object.values(AI_MODELS).find((model) => model.id === selectedProfile.modelId);
  const modelStatus = slots[selectedProfile.modelId];
  const taille = (modele) => `${((modele.modelBytes + modele.projectorBytes) / 1e9).toFixed(2)} Go`;
  return `<section class="ecran accueil"><h1>Bienvenue, ${esc(D.profil()?.pseudonyme ?? '')}</h1>
    <h2>Choisir une IA locale</h2>
    <p>Choisissez librement un profil. Le modèle vision + analyse est téléchargé une seule fois, fonctionne hors ligne et est libéré après chaque analyse. Taille disque et RAM minimale recommandée sont affichées avant installation.</p>
    ${error ? `<div class="bandeau danger" role="alert">${esc(error)}</div>` : ''}
    <div class="liste" role="group" aria-label="Profils matériels">
      ${AI_PROFILES.map((profile) => {
        const model = Object.values(AI_MODELS).find((entry) => entry.id === profile.modelId);
        const profileStatus = slots[profile.modelId];
        return `<article class="carte pad">
          <label class="case"><input type="radio" name="ia-profil" data-act="onb-ia-profil" data-id="${profile.id}" ${profile.id === selectedProfile.id ? 'checked' : ''} ${!profile.available || S.iaInstallationEnCours ? 'disabled' : ''}>
            <strong>${esc(profile.name)}</strong> · ${esc(profile.hardware)}</label>
          <p>${esc(model.name)} · ${taille(model)} disque · RAM minimale ${model.ramMinGb} Go · n_ctx ${model.nCtx} / n_batch ${model.nBatch}</p>
          <p class="aide">${esc(profile.note)}</p>
          <p>${profile.available ? profileStatus?.ready ? '<span class="ok">Installé et testé</span>' : profileStatus?.installed ? '<span class="ok">Installé, test à effectuer</span>' : '<strong>Non installé</strong>' : '<strong>Non disponible dans cette application</strong>'}</p>
        </article>`;
      }).join('')}
    </div>
    <h3>Futur / appareils très haute mémoire (2027+)</h3>
    ${ARCHIVED_MODELS.map((model) => `<article class="carte pad"><strong>${esc(model.name)}</strong> · ${esc(model.disk)} · RAM ${esc(model.ram)}
      <p class="bandeau danger" role="note">⚠️ Expérimental — risque élevé de manque de mémoire et de fermeture de l’application (OOM). Non proposé au téléchargement.</p></article>`).join('')}
    <p class="aide">Le profil actif utilise ${esc(selectedModel.name)}. L’exécution Android actuelle est CPU-only : les mentions Tensor et Snapdragon désignent le matériel cible, pas une accélération dédiée. Le profil iPhone est informatif; aucun plugin iOS n’est présent dans cette version.</p>
    <p>${modelStatus?.ready ? '<span class="ok">Modèle prêt à être utilisé.</span>' : modelStatus?.installed ? '<span class="ok">Modèle installé; le test fonctionnel reste à effectuer.</span>' : '<strong>Aucun téléchargement ne démarre sans votre choix.</strong>'}</p>
    ${S.iaInstallationEnCours ? `<div class="progression-ia" role="status" aria-live="polite"><span class="spinner" aria-hidden="true"></span><span>${esc(S.iaProgressionInstallation)} · ${S.iaTempsEcoule}s écoulées</span></div>` : `<p class="meta" aria-live="polite">${esc(S.iaProgressionInstallation)}</p>`}
    <label class="ia-delai">Délai maximal du test natif<select id="ia-test-timeout" data-bind="ia-test-timeout">
      ${[[90000, '90 secondes'], [180000, '3 minutes'], [300000, '5 minutes'], [600000, '10 minutes']].map(([value, label]) => `<option value="${value}" ${delaiTestIA() === value ? 'selected' : ''}>${label}</option>`).join('')}
    </select></label>
    ${S.iaTestNatifEnCours ? '<button class="btn petit danger" data-act="onb-ia-annuler">Annuler le test natif</button>' : ''}
    <details class="ia-diagnostic" ${S.iaDiagnostics.length ? 'open' : ''}><summary>Journal de diagnostic (${S.iaDiagnostics.length} lignes)</summary>
      <pre id="ia-diagnostic-log">${esc(S.iaDiagnostics.join('\n'))}</pre><button class="btn petit" data-act="ia-copier-log">Copier le log</button></details>
    <div class="actions-bas">
      <button class="btn primaire grand" data-act="onb-ia-installer-selection" ${selectedProfile.available && !modelStatus?.ready && !S.iaInstallationEnCours ? '' : 'disabled'}>${modelStatus?.installed ? 'Tester le modèle sélectionné' : 'Installer et tester le modèle sélectionné'}</button>
      ${importerModeleDisponible() && selectedProfile.available && !modelStatus?.installed ? `<button class="btn grand" data-act="onb-ia-importer" data-model="${selectedProfile.modelId}" ${S.iaInstallationEnCours ? 'disabled' : ''}>Importer ses deux fichiers GGUF</button>` : ''}
      <button class="btn grand" data-act="onb-ia-terminer" ${modelStatus?.ready && !S.iaInstallationEnCours ? '' : 'disabled'}>Continuer vers Cuisine Magique</button>
    </div>
    <button class="btn" data-act="onb-ia-passer" ${S.iaInstallationEnCours ? 'disabled' : ''}>Passer cette étape et configurer plus tard dans Profil</button>
  </section>`;
}

function preparerTestIA(id) {
  S.iaTestNatifEnCours = true;
  S.iaProgressionInstallation = `Test natif de ${id} en cours…`;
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
    if (progression?.modelId && S.onboardingIA) ajouterDiagnosticIA(progression);
    if (progression?.phase) {
      S.iaProgressionInstallation = progression.phase;
    } else {
      const format = (octets) => octets >= 1073741824 ? `${(octets / 1073741824).toFixed(2)} Gio` : `${(octets / 1048576).toFixed(0)} Mio`;
      const total = progression.totalBytes > 0 ? format(progression.totalBytes) : 'taille inconnue';
      S.iaProgressionInstallation = `${progression.fileName} : ${format(progression.receivedBytes)} / ${total}`;
    }
    dessiner();
  });
}

ACTIONS['onb-ia-annuler'] = async () => {
  if (!S.iaTestNatifEnCours) return;
  await cancelSequentialCheck();
  S.iaProgressionInstallation = 'Annulation native demandée…';
  ajouterDiagnosticIA({ modelId: profilIA().modelId, phase: S.iaProgressionInstallation });
  await dessiner();
};
BIND['ia-test-timeout'] = (el) => definirDelaiTestIA(el.value);
ACTIONS['onb-ia-profil'] = (el) => {
  definirProfilIA(el.dataset.id);
  dessiner();
};
ACTIONS['onb-ia-installer-selection'] = async (el) => {
  const profile = profilIA();
  if (!profile.available) throw new Error('Ce profil n’est pas disponible dans cette application.');
  const model = Object.values(AI_MODELS).find((entry) => entry.id === profile.modelId);
  el.disabled = true;
  const operation = ++operationIA;
  S.iaInstallationEnCours = true;
  S.iaTestNatifEnCours = false;
  S.iaDiagnostics = [];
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
    let modelStatus = status.slots[model.id];
    if (!modelStatus?.installed) {
      S.iaProgressionInstallation = `Téléchargement de ${model.name}…`;
      await dessiner();
      await installerModele(model.id);
      if (operation !== operationIA) return;
      status = await checkModelsStatus();
      modelStatus = status?.slots?.[model.id];
    }
    if (!modelStatus?.ready) {
      S.iaProgressionInstallation = `Test natif de ${model.name}…`;
      await dessiner();
      preparerTestIA(model.id);
      await dessiner();
      await runSequentialCheck(model.id);
      S.iaTestNatifEnCours = false;
      if (operation !== operationIA) return;
    }
    S.iaProgressionInstallation = '';
    toast('Le modèle sélectionné est installé et testé.');
  } catch (e) {
    if (operation !== operationIA) return;
    S.iaTestNatifEnCours = false;
    ajouterDiagnosticIA({ modelId: model.id, phase: 'Erreur du test', errorCode: e?.code, errorMessage: messageErreur(e) });
    S.iaProgressionInstallation = `Test arrêté : ${messageErreur(e)}`;
    toast(messageErreur(e), 'erreur');
  } finally {
    if (operation !== operationIA) return;
    S.iaTestNatifEnCours = false;
    if (chronoInstallationIA) clearInterval(chronoInstallationIA);
    chronoInstallationIA = null;
    S.iaInstallationEnCours = false;
    await dessiner();
  }
};
ACTIONS['onb-ia-importer'] = async (el) => {
  el.disabled = true;
  const modelId = el.dataset.model ?? profilIA().modelId;
  const operation = ++operationIA;
  S.iaInstallationEnCours = true;
  S.iaTestNatifEnCours = false;
  S.iaDiagnostics = [];
  S.iaTempsEcoule = 0;
  S.iaProgressionInstallation = 'Sélection des fichiers GGUF…';
  chronoInstallationIA = setInterval(() => {
    S.iaTempsEcoule += 1;
    const texte = racine.querySelector('.progression-ia span:last-child');
    if (texte) texte.textContent = `${S.iaProgressionInstallation} · ${S.iaTempsEcoule}s écoulées`;
  }, 1000);
  suivreProgressionInstallationIA();
  await dessiner();
  try {
    const result = await importerModeleDepuisFichiers(modelId);
    if (operation !== operationIA || result?.cancelled) return;
    S.iaProgressionInstallation = 'Test natif du modèle importé…';
    await dessiner();
    preparerTestIA(modelId);
    await dessiner();
    await runSequentialCheck(modelId);
    S.iaTestNatifEnCours = false;
    if (operation !== operationIA) return;
    toast('Le modèle importé a été testé.');
  } catch (e) {
    if (operation === operationIA) {
      S.iaTestNatifEnCours = false;
      ajouterDiagnosticIA({ modelId, phase: 'Erreur du test', errorCode: e?.code, errorMessage: messageErreur(e) });
      S.iaProgressionInstallation = `Test arrêté : ${messageErreur(e)}`;
      toast(messageErreur(e), 'erreur');
    }
  } finally {
    if (operation !== operationIA) return;
    S.iaTestNatifEnCours = false;
    if (chronoInstallationIA) clearInterval(chronoInstallationIA);
    chronoInstallationIA = null;
    S.iaInstallationEnCours = false;
    el.disabled = false;
    await dessiner();
  }
};
ACTIONS['onb-ia-terminer'] = async () => {
  const status = await checkModelsStatus();
  if (!profilIA().available || !status?.slots?.[profilIA().modelId]?.ready) {
    throw new Error('Installez et testez le profil sélectionné, ou passez cette étape pour continuer sans IA.');
  }
  S.onboardingIA = false;
  localStorage.removeItem(CLE_IA_INSTALLATION_TERMINEE);
  toast('Votre IA locale est prête.');
  await dessiner();
};
ACTIONS['onb-ia-passer'] = async () => {
  if (S.iaInstallationEnCours) return;
  S.onboardingIA = false;
  localStorage.setItem(CLE_IA_INSTALLATION_TERMINEE, '1');
  toast('Configuration IA reportée. Vous pourrez la reprendre dans Profil.');
  await dessiner();
};

ACTIONS['ia-copier-log'] = async () => {
  if (!navigator.clipboard?.writeText) throw new Error('La copie du journal n’est pas disponible dans ce contexte.');
  await navigator.clipboard.writeText(S.iaDiagnostics.join('\n'));
  toast('Journal de diagnostic copié.');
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
        const modelStatus = await avecDelai(
          checkModelsStatus(),
          20000,
          'Le diagnostic IA ne répond pas après 20 secondes.',
        );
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
