// Les réglages IA sont locaux et ne contiennent aucune clé/API.
import { modeleConfigure, configurerModele, SLOTS } from './ia-adaptateur.js';
export const getModele = () => modeleConfigure('analyse');
export const setModele = (m) => configurerModele('analyse', m);
export const getCle = () => '';
export const setCle = () => { throw new Error('Les clés API sont désactivées : Cuisine Magique utilise exclusivement les IA locales.'); };
export const cleMasquee = () => '';
export { SLOTS };
