// État partagé et registre d'actions (délégation d'événements : data-act="nom").
export const S = {
  onglet: 'inventaire',
  recherche: '',
  ouverts: new Set(),
  recettes: { vue: null },
  cuisine: { segment: 'etapes', realisation: null },
  installation: null,
  scan: null,
  photo: null,
  onboardingIA: false,
  iaModeInstallation: 'recommandee',
  iaSelectionInstallation: { vision: true, analyse: true },
  iaInstallationEnCours: false,
  iaTestNatifEnCours: false,
  iaProgressionInstallation: '',
  iaTempsEcoule: 0,
  iaDiagnostics: [],
};
export const ACTIONS = {};
export const BIND = {}; // gestionnaires d'événements input : data-bind="ns.chemin"
export function ajouterDiagnosticIA(event) {
  const details = [
    event.modelId && `modelId=${event.modelId}`,
    event.phase && `étape=${event.phase}`,
    event.modelPath && `modelPath=${event.modelPath} (${event.modelBytes ?? '?'} octets)`,
    event.projectorPath && `projectorPath=${event.projectorPath} (${event.projectorBytes ?? '?'} octets)`,
    event.nCtx != null && `n_ctx=${event.nCtx}`,
    event.nBatch != null && `n_batch=${event.nBatch}`,
    event.nUbatch != null && `n_ubatch=${event.nUbatch}`,
    event.errorCode && `code=${event.errorCode}`,
    event.errorMessage && `erreur=${event.errorMessage}`,
  ].filter(Boolean);
  if (details.length) S.iaDiagnostics = [...S.iaDiagnostics, details.join(' · ')].slice(-40);
}
let rafraichir = () => {};
export const definirRafraichir = (fn) => { rafraichir = fn; };
export const render = () => rafraichir();
