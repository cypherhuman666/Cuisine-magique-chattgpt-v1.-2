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
  iaProgressionInstallation: '',
  iaTempsEcoule: 0,
};
export const ACTIONS = {};
export const BIND = {}; // gestionnaires d'événements input : data-bind="ns.chemin"
let rafraichir = () => {};
export const definirRafraichir = (fn) => { rafraichir = fn; };
export const render = () => rafraichir();
