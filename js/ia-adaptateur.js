// Orchestrateur local : les deux modèles ne sont jamais résidents simultanément.
// Le runtime natif/WebGPU est injecté par la coque. Aucun appel réseau n'est effectué ici.
export const SLOTS = {
  vision: {
    id: 'minicpm-v-4.7-1b', nom: 'MiniCPM-V 4.7 1B', taille: 'environ 1,8 Go (GGUF Q4_K_M + projecteur)', role: 'Vision / OCR brute',
    urlDepot: 'https://huggingface.co/openbmb/MiniCPM-V-4.7-1B-gguf',
    urlModele: 'https://huggingface.co/openbmb/MiniCPM-V-4.7-1B-gguf/resolve/main/MiniCPM-V-4_7-1B-Q4_K_M.gguf?download=true',
    urlProjecteur: 'https://huggingface.co/openbmb/MiniCPM-V-4.7-1B-gguf/resolve/main/mmproj-model-f16.gguf?download=true',
  },
  analyse: {
    id: 'gemma-4-e4b', nom: 'Gemma 4 E4B', taille: 'environ 5,6 Go (GGUF Q4_0 + projecteur)', role: 'Analyse / structuration',
    urlDepot: 'https://huggingface.co/ggml-org/gemma-4-E4B-it-GGUF',
    urlModele: 'https://huggingface.co/ggml-org/gemma-4-E4B-it-GGUF/resolve/main/gemma-4-E4B-it-Q4_0.gguf?download=true',
    urlProjecteur: 'https://huggingface.co/ggml-org/gemma-4-E4B-it-GGUF/resolve/main/mmproj-gemma-4-E4B-it-BF16.gguf?download=true',
  },
};
const CLE = 'cm:ia-locale:';
const memoire = new Map();
const lire = (k) => globalThis.localStorage?.getItem(k) ?? memoire.get(k) ?? null;
const ecrire = (k, v) => { if (globalThis.localStorage) globalThis.localStorage.setItem(k, v); else memoire.set(k, v); };
let runtime = null;
let gestionnaireNatif = null;
export function definirRuntimeLocal(r) { runtime = r ?? null; }
export function runtimeLocal() { return runtime ?? globalThis.CuisineMagiqueLocalAI ?? null; }
function installateurNatif() {
  const c = globalThis.Capacitor;
  if (!gestionnaireNatif && c?.isNativePlatform?.() && c.registerPlugin) {
    gestionnaireNatif = c.registerPlugin('LocalModelInstaller');
  }
  return gestionnaireNatif;
}
export function ecouterProgressionInstallation(callback) {
  const plugin = installateurNatif();
  return plugin?.addListener?.('downloadProgress', callback) ?? null;
}
export const modeleConfigure = (slot) => lire(CLE + slot) || SLOTS[slot]?.id;
export function configurerModele(slot, id) {
  if (!SLOTS[slot] || typeof id !== 'string' || !id.trim()) throw new Error('Configuration de modèle invalide.');
  ecrire(CLE + slot, id.trim());
}
export async function statutModele(slot) {
  if (!SLOTS[slot]) throw new Error('Slot IA invalide.');
  const r = runtimeLocal();
  const id = modeleConfigure(slot);
  const plugin = installateurNatif();
  const natif = !r?.isInstalled && plugin?.status ? await plugin.status({ id }) : null;
  const installe = r?.isInstalled ? await r.isInstalled(id) : !!natif?.installed;
  const actif = r?.isActive ? await r.isActive(id) : false;
  const inferenceDisponible = !!(r?.load && r?.unload && r?.runVision && r?.runAnalysis);
  return { id, installe, actif, disponible: !!r, inferenceDisponible };
}
export async function installerModele(slot, onProgress = () => {}) {
  if (!SLOTS[slot]) throw new Error('Slot IA invalide.');
  const r = runtimeLocal();
  const id = modeleConfigure(slot);
  if (r?.install) return r.install(id, onProgress);
  const plugin = installateurNatif();
  if (!plugin?.install) throw new Error('Le téléchargement natif des modèles est disponible uniquement dans la coque Android.');
  return plugin.install({ id });
}
export async function activerModele(slot) {
  if (!SLOTS[slot]) throw new Error('Slot IA invalide.');
  const r = runtimeLocal();
  if (!r?.activate) throw new Error('Les fichiers sont installables, mais aucun moteur natif d’inférence GGUF n’est intégré à cette version.');
  return r.activate(modeleConfigure(slot));
}
export async function desinstallerModele(slot) {
  if (!SLOTS[slot]) throw new Error('Slot IA invalide.');
  const r = runtimeLocal();
  const id = modeleConfigure(slot);
  if (r?.uninstall) return r.uninstall(id);
  const plugin = installateurNatif();
  if (!plugin?.uninstall) throw new Error('La suppression native des modèles est disponible uniquement dans la coque Android.');
  return plugin.uninstall({ id });
}
function validerVision(data) {
  const liste = Array.isArray(data) ? data : data?.articles;
  if (!Array.isArray(liste)) throw new Error('L’IA Vision n’a pas retourné une liste JSON valide.');
  return liste.slice(0, 100).map((x) => ({
    libelle_brut: String(x.libelle_brut ?? '').trim().slice(0, 120),
    confiance_pm: Math.max(0, Math.min(1000, Math.round(Number(x.confiance_pm) || 0))),
    quantite_estimee: Number.isFinite(Number(x.quantite_estimee)) && Number(x.quantite_estimee) > 0 ? Number(x.quantite_estimee) : null,
    unite_estimee: x.unite_estimee ? String(x.unite_estimee).slice(0, 20) : null,
    texte_etiquette: x.texte_etiquette ? String(x.texte_etiquette).slice(0, 240) : null,
    date_limite_lue: /^\d{4}-\d{2}-\d{2}$/.test(x.date_limite_lue ?? '') ? x.date_limite_lue : null,
  })).filter((x) => x.libelle_brut);
}
function validerAnalyse(data, vision) {
  const liste = Array.isArray(data) ? data : data?.articles;
  if (!Array.isArray(liste)) throw new Error('L’IA d’analyse n’a pas retourné une liste JSON valide.');
  return liste.slice(0, 100).map((x) => ({
    nom: String(x.nom ?? x.libelle_brut ?? '').trim().slice(0, 120),
    ingredient_connu: x.ingredient_connu ? String(x.ingredient_connu).trim().slice(0, 80) : null,
    confiance_pm: Math.max(0, Math.min(1000, Math.round(Number(x.confiance_pm) || 0))),
    quantite: x.quantite && Number(x.quantite.valeur) > 0 ? { valeur: Number(x.quantite.valeur), unite: String(x.quantite.unite ?? '').slice(0, 20) } : null,
    remarque: String(x.remarque ?? '').slice(0, 140),
    texteEtiquette: x.texte_etiquette ?? null,
    dateLimiteLue: x.date_limite_lue ?? null,
  })).filter((x) => x.nom);
}

/**
 * Contrat runtime : load(id), unload(id), runVision({images}), runAnalysis({vision,images,stock,ingredients}).
 * Images restent des objets Blob/DataURL locaux. L'IA ne reçoit jamais de clé ni de requête HTTP.
 */
export async function analyserInventaireLocal({ images, stock, ingredients, emplacementId, signal, onEtape = () => {} }) {
  if (!emplacementId) throw new Error('Choisissez une zone de stockage avant de lancer la photo.');
  if (!Array.isArray(images) || !images.length) throw new Error('Ajoutez au moins une photo.');
  const r = runtimeLocal();
  if (!r?.load || !r?.unload || !r?.runVision || !r?.runAnalysis) {
    throw new Error('Moteur IA local absent. La PWA ne télécharge ni n’exécute encore les poids des modèles ; installez la coque native avec son runtime IA.');
  }
  const visionId = modeleConfigure('vision');
  const analyseId = modeleConfigure('analyse');
  let brut;
  onEtape('chargement-vision');
  await r.load(visionId, { signal });
  try {
    onEtape('vision-ocr');
    brut = validerVision(await r.runVision({ images, emplacementId, signal, schema: 'cm.vision.v1', instruction: 'Ne décris que les éléments réellement visibles. N’invente jamais le contenu opaque ou caché.' }));
  } finally {
    await r.unload(visionId);
  }
  if (signal?.aborted) throw new DOMException('Analyse annulée', 'AbortError');
  onEtape('chargement-analyse');
  await r.load(analyseId, { signal });
  try {
    onEtape('analyse-structuration');
    const resultat = await r.runAnalysis({ vision: brut, images, stock, ingredients, emplacementId, signal, schema: 'cm.inventory.v1', instruction: 'Déduplique avec le stock fourni. Ne crée jamais de quantité si elle est inconnue. Signale les incertitudes.' });
    return { vision: brut, articles: validerAnalyse(resultat, brut), emplacementId };
  } finally {
    await r.unload(analyseId);
  }
}

// Stub déterministe destiné aux tests et à la prévisualisation web, jamais activé par défaut.
export function creerRuntimeStub({ vision = [], analyse = null } = {}) {
  const journal = [];
  let charge = null;
  return {
    journal,
    async load(id) { if (charge) throw new Error('Deux modèles ne peuvent pas être chargés simultanément.'); charge = id; journal.push(['load', id]); },
    async unload(id) { if (charge !== id) throw new Error('Déchargement du mauvais modèle.'); journal.push(['unload', id]); charge = null; },
    async runVision() { if (!charge) throw new Error('Aucun modèle chargé.'); return vision; },
    async runAnalysis(input) { if (!charge) throw new Error('Aucun modèle chargé.'); return analyse ?? { articles: input.vision.map((x) => ({ nom: x.libelle_brut, confiance_pm: x.confiance_pm })) }; },
    isInstalled: () => true, isActive: (id) => charge === id,
  };
}
