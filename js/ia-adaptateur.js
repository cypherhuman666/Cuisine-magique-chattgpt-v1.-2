// Les profils sont des recommandations matérielles, pas des accélérations TPU/GPU.
export const AI_MODELS = {
  qwen35_4b: {
    id: 'qwen35-4b',
    name: 'Qwen3.5 4B Q4_K_M + mmproj F16',
    modelFile: 'Qwen3.5-4B-Q4_K_M.gguf',
    modelUrl: 'https://huggingface.co/unsloth/Qwen3.5-4B-GGUF/resolve/main/Qwen3.5-4B-Q4_K_M.gguf?download=true',
    projectorFile: 'mmproj-F16.gguf',
    projectorUrl: 'https://huggingface.co/unsloth/Qwen3.5-4B-GGUF/resolve/main/mmproj-F16.gguf?download=true',
    modelBytes: 2740937888,
    projectorBytes: 672423616,
    ramMinGb: 8,
    nCtx: 2048,
    nBatch: 256,
    nUbatch: 128,
  },
  qwen35_2b: {
    id: 'qwen35-2b',
    name: 'Qwen3.5 2B Q4_K_M + mmproj F16',
    modelFile: 'Qwen3.5-2B-Q4_K_M.gguf',
    modelUrl: 'https://huggingface.co/unsloth/Qwen3.5-2B-GGUF/resolve/main/Qwen3.5-2B-Q4_K_M.gguf?download=true',
    projectorFile: 'mmproj-F16.gguf',
    projectorUrl: 'https://huggingface.co/unsloth/Qwen3.5-2B-GGUF/resolve/main/mmproj-F16.gguf?download=true',
    modelBytes: 1280835840,
    projectorBytes: 668227264,
    ramMinGb: 6,
    nCtx: 1536,
    nBatch: 128,
    nUbatch: 128,
  },
};

const PROFILE_ID_KEY = 'cm:ia:profil-materiel';
const CHECK_TIMEOUT_KEY = 'cm:ia:delai-test-ms';
const DEFAULT_CHECK_TIMEOUT_MS = 300000;
export const AI_PROFILES = [
  { id: 'pixel-10-pro', name: 'Pixel 10 Pro', hardware: 'Google Tensor · haut de gamme', modelId: 'qwen35-4b', available: true, note: 'Exécution CPU dans cette version : aucune accélération TPU/Tensor.' },
  { id: 'samsung-snapdragon', name: 'Samsung haut de gamme', hardware: 'Snapdragon · haut de gamme', modelId: 'qwen35-4b', available: true, note: 'Exécution CPU dans cette version : aucune accélération Qualcomm.' },
  { id: 'android-standard', name: 'Android standard / basique', hardware: 'Téléphone Android courant', modelId: 'qwen35-2b', available: true, note: 'Profil léger, exécution CPU.' },
  { id: 'iphone-apple-silicon', name: 'iPhone', hardware: 'Apple Silicon', modelId: 'qwen35-4b', available: false, note: 'Information seulement : ce dépôt ne contient pas encore de plugin natif iOS.' },
];

export const ARCHIVED_MODELS = [
  { id: 'minicpm-v-4.7-1b', name: 'MiniCPM-V 4.7 1B', disk: 'environ 1,8 Go', ram: '12–16 Go', warning: true },
  { id: 'gemma-4-e4b', name: 'Gemma 4 E4B', disk: 'environ 5,6 Go', ram: '12–16 Go', warning: true },
];

export const SLOTS = {
  vision: { id: AI_MODELS.qwen35_4b.id, nom: 'Qwen3.5', taille: 'Modèle local multimodal', role: 'Vision / OCR' },
  analyse: { id: AI_MODELS.qwen35_4b.id, nom: 'Qwen3.5', taille: 'Modèle local multimodal', role: 'Analyse / structuration' },
};
const memoire = new Map();
const lire = (k) => globalThis.localStorage?.getItem(k) ?? memoire.get(k) ?? null;
const ecrire = (k, v) => { if (globalThis.localStorage) globalThis.localStorage.setItem(k, v); else memoire.set(k, v); };
let runtime = null;
let gestionnaireNatif = null;
let managerNatif = null;
let moteurNatif = null;
export function definirRuntimeLocal(r) { runtime = r ?? null; }
export function runtimeLocal() { return runtime ?? globalThis.CuisineMagiqueLocalAI ?? runtimeAndroid(); }
function gestionnaireModeles() {
  const c = globalThis.Capacitor;
  if (!managerNatif && c?.isNativePlatform?.() && c.registerPlugin) {
    managerNatif = c.registerPlugin('ModelManager');
  }
  return managerNatif;
}
function installateurNatif() {
  const c = globalThis.Capacitor;
  if (!gestionnaireNatif && c?.isNativePlatform?.() && c.registerPlugin) {
    gestionnaireNatif = c.registerPlugin('LocalModelInstaller');
  }
  return gestionnaireNatif;
}
function runtimeAndroid() {
  const c = globalThis.Capacitor;
  if (!c?.isNativePlatform?.() || !c.registerPlugin) return null;
  if (!moteurNatif) {
    const plugin = c.registerPlugin('LocalModelInference');
    moteurNatif = {
      async load(id, params = {}) {
        const { signal: _signal, ...modelParams } = params;
        return plugin.load({ id, ...modelParams, ...paramsPourModele(id) });
      },
      async activate(id, params = {}) {
        const { signal: _signal, ...modelParams } = params;
        return plugin.load({ id, ...modelParams, ...paramsPourModele(id) });
      },
      async unload(id) { return plugin.unload({ id }); },
      async isActive(id) { return (await plugin.status({ id })).active; },
      async runVision(input) {
        const articles = [];
        for (const image of input.images) {
          verifierAnnulation(input.signal);
          const prompt = [
            'Examine cette image de produits alimentaires. Décris uniquement ce qui est visible et lisible.',
            input.instruction,
            'Retourne uniquement un JSON de la forme {"articles":[{"libelle_brut":"nom observé","confiance_pm":0,"quantite_estimee":null,"unite_estimee":null,"texte_etiquette":null,"date_limite_lue":null}]}.',
            'confiance_pm est un entier de 0 à 1000. Ne devine jamais les quantités ni dates illisibles.',
            'Image : <__media__>',
          ].join('\n');
          const result = await plugin.runVision({ prompt, image: await imageBase64(image) });
          verifierAnnulation(input.signal);
          const parsed = lireJsonModele(result?.text);
          const list = Array.isArray(parsed) ? parsed : parsed?.articles;
          if (!Array.isArray(list)) throw new Error('L’IA Vision n’a pas retourné une liste JSON valide.');
          articles.push(...list);
        }
        return { articles };
      },
      async runAnalysis(input) {
        verifierAnnulation(input.signal);
        const donnees = JSON.stringify({
          observations_vision: input.vision,
          stock_existant_dans_la_zone: input.stock,
          ingredients_connus: input.ingredients,
          zone: input.emplacementId,
        });
        const prompt = [
          'Structure les produits observés pour un inventaire alimentaire. Retourne uniquement un JSON {"articles":[...]} avec nom, ingredient_connu, confiance_pm, quantite:{valeur,unite}, remarque, texte_etiquette et date_limite_lue.',
          input.instruction,
          'Déduplique les mêmes produits. Ne retourne pas un produit déjà présent dans le stock sauf si une nouvelle quantité est clairement visible. Utilise uniquement les unités piece, g, kg, ml, cl ou l. Les valeurs inconnues doivent être nulles.',
          `Données locales : ${donnees}`,
        ].join('\n');
        if (prompt.length > 12000) throw new Error('Le stock et les observations sont trop volumineux pour être analysés en une fois.');
        const result = await plugin.runAnalysis({ prompt });
        verifierAnnulation(input.signal);
        return lireJsonModele(result?.text);
      },
    };
  }
  return moteurNatif;
}

function verifierAnnulation(signal) {
  if (signal?.aborted) throw new DOMException('Analyse annulée', 'AbortError');
}

async function imageBase64(image) {
  if (typeof image === 'string') {
    const encoded = image.startsWith('data:') ? image.slice(image.indexOf(',') + 1) : image;
    if (!encoded) throw new Error('Image vide.');
    return encoded;
  }
  if (!image?.arrayBuffer) throw new Error('Format d’image non pris en charge par le moteur Android.');
  const bytes = new Uint8Array(await image.arrayBuffer());
  if (!bytes.length) throw new Error('Image vide.');
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  }
  return btoa(binary);
}

function lireJsonModele(text) {
  const source = String(text ?? '').trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '').trim();
  try { return JSON.parse(source); } catch {
    const debutObjet = source.indexOf('{');
    const finObjet = source.lastIndexOf('}');
    if (debutObjet >= 0 && finObjet > debutObjet) {
      try { return JSON.parse(source.slice(debutObjet, finObjet + 1)); } catch { /* tente une liste JSON nue */ }
    }
    const debutListe = source.indexOf('[');
    const finListe = source.lastIndexOf(']');
    if (debutListe >= 0 && finListe > debutListe) {
      try { return JSON.parse(source.slice(debutListe, finListe + 1)); } catch { /* réponse illisible */ }
    }
    throw new Error('La réponse du modèle local ne contient pas de JSON lisible.');
  }
}
export function ecouterProgressionInstallation(callback) {
  const plugin = gestionnaireModeles()?.addListener ? gestionnaireModeles() : installateurNatif();
  return plugin?.addListener?.('downloadProgress', callback) ?? null;
}
export function importerModeleDisponible() {
  const manager = gestionnaireModeles();
  return !!(manager?.selectModelDocument && manager?.importModelFromUri) || !!installateurNatif()?.importFromFiles;
}
export async function checkModelsStatus() {
  const c = globalThis.Capacitor;
  if (!c?.isNativePlatform?.()) {
    throw new Error('Le gestionnaire natif des modèles est indisponible hors de la coque Android Capacitor.');
  }
  if (!c.registerPlugin) {
    throw new Error('Le pont Capacitor est chargé, mais registerPlugin est indisponible.');
  }
  const manager = gestionnaireModeles();
  if (!manager) {
    throw new Error('Le plugin Capacitor ModelManager n’a pas pu être créé.');
  }
  if (typeof manager.checkModelsStatus !== 'function') {
    throw new Error('Le plugin Capacitor ModelManager est absent ou ne fournit pas checkModelsStatus.');
  }
  try {
    return await manager.checkModelsStatus();
  } catch (error) {
    throw new Error(`Échec du plugin Capacitor ModelManager : ${error?.message || String(error)}`);
  }
}
export function modeleConfigure(slot) {
  if (!SLOTS[slot]) throw new Error('Slot IA invalide.');
  return modeleActif();
}
export function configurerModele(slot, id) {
  if (!SLOTS[slot] || typeof id !== 'string' || !id.trim()) throw new Error('Configuration de modèle invalide.');
  const model = Object.values(AI_MODELS).find((candidate) => candidate.id === id.trim());
  if (model) {
    const profile = AI_PROFILES.find((candidate) => candidate.available && candidate.modelId === model.id);
    if (!profile) throw new Error('Aucun profil Android disponible pour ce modèle.');
    definirProfilIA(profile.id);
    return;
  }
  if (id === 'gemma-4-e4b' || id === 'gemma-4-e2b' || id === 'minicpm-v-4.7-1b') {
    definirProfilIA('android-standard');
    return;
  }
  throw new Error('Modèle IA non pris en charge.');
}

export function profilIA() {
  const saved = lire(PROFILE_ID_KEY);
  return AI_PROFILES.find((profile) => profile.id === saved) ?? AI_PROFILES.find((profile) => profile.id === 'android-standard');
}

export function definirProfilIA(id) {
  const profile = AI_PROFILES.find((candidate) => candidate.id === id);
  if (!profile) throw new Error('Profil matériel IA invalide.');
  ecrire(PROFILE_ID_KEY, profile.id);
}

export function modeleActif() {
  return profilIA().modelId;
}

export function modeleInfo(id = modeleActif()) {
  return Object.values(AI_MODELS).find((model) => model.id === id) ?? null;
}

export function paramsPourModele(id = modeleActif()) {
  const model = modeleInfo(id);
  if (!model) throw new Error('Modèle GGUF inconnu.');
  return { nCtx: model.nCtx, nBatch: model.nBatch, nUbatch: model.nUbatch };
}

export function delaiTestIA() {
  const saved = Number(lire(CHECK_TIMEOUT_KEY));
  return [90000, 180000, 300000, 600000].includes(saved) ? saved : DEFAULT_CHECK_TIMEOUT_MS;
}

export function definirDelaiTestIA(milliseconds) {
  if (![90000, 180000, 300000, 600000].includes(Number(milliseconds))) {
    throw new Error('Délai de test IA invalide.');
  }
  ecrire(CHECK_TIMEOUT_KEY, String(milliseconds));
}

function modelIdPour(slotOuModele) {
  if (Object.values(AI_MODELS).some((model) => model.id === slotOuModele)) return slotOuModele;
  if (ARCHIVED_MODELS.some((model) => model.id === slotOuModele)) return slotOuModele;
  if (!SLOTS[slotOuModele]) throw new Error('Modèle IA invalide.');
  return modeleActif();
}

export async function statutModele(slot) {
  const id = modelIdPour(slot);
  const r = runtimeLocal();
  const manager = gestionnaireModeles();
  const modelStatus = manager?.checkModelsStatus ? (await manager.checkModelsStatus())?.slots?.[id] : null;
  const plugin = installateurNatif();
  const natif = modelStatus ?? (!r?.isInstalled && plugin?.status ? await plugin.status({ id }) : null);
  const installe = r?.isInstalled ? await r.isInstalled(id) : !!natif?.installed;
  const actif = r?.isActive ? await r.isActive(id) : false;
  const inferenceDisponible = !!(r?.load && r?.activate && r?.unload && r?.runVision && r?.runAnalysis);
  return { id, installe, actif, pret: !!natif?.ready, disponible: !!r, inferenceDisponible };
}
export async function installerModele(slot, onProgress = () => {}) {
  const id = modelIdPour(slot);
  if (!modeleInfo(id)) throw new Error('Ce modèle est archivé et n’est pas proposé à l’installation.');
  const r = runtimeLocal();
  if (r?.install) return r.install(id, onProgress);
  const manager = gestionnaireModeles();
  if (manager?.downloadModel) {
    const config = modeleInfo(id);
    if (!config) throw new Error('Modèle GGUF inconnu.');
    await manager.downloadModel({ slot: id, url: config.modelUrl, expectedSize: config.modelBytes });
    await manager.downloadModel({ slot: id, url: config.projectorUrl, expectedSize: config.projectorBytes });
    return manager.checkModelsStatus();
  }
  const plugin = installateurNatif();
  if (!plugin?.install) throw new Error('Le téléchargement natif des modèles est disponible uniquement dans la coque Android.');
  return plugin.install({ id });
}
export async function importerModeleDepuisFichiers(slot) {
  const id = modelIdPour(slot);
  if (!modeleInfo(id)) throw new Error('Ce modèle est archivé et ne peut pas être importé.');
  const manager = gestionnaireModeles();
  if (manager?.selectModelDocument && manager?.importModelFromUri) {
    for (let index = 0; index < 2; index++) {
      const selection = await manager.selectModelDocument({ slot: id });
      if (selection?.cancelled) return selection;
      if (!selection?.uri) throw new Error('Le sélecteur n’a retourné aucun fichier.');
      await manager.importModelFromUri({ slot: id, uri: selection.uri });
    }
    return manager.checkModelsStatus();
  }
  const plugin = installateurNatif();
  if (!plugin?.importFromFiles) throw new Error('L’import des modèles depuis les fichiers est disponible uniquement dans l’application Android.');
  return plugin.importFromFiles({ id });
}
export async function runSequentialCheck(slot, { timeoutMs = delaiTestIA() } = {}) {
  const id = modelIdPour(slot);
  if (!modeleInfo(id)) throw new Error('Ce modèle est archivé et ne peut pas être testé.');
  const manager = gestionnaireModeles();
  if (!manager?.runSequentialCheck) throw new Error('Le test natif des modèles est disponible uniquement dans l’application Android mise à jour.');
  if (!Number.isFinite(timeoutMs) || timeoutMs < 1000) throw new Error('Délai de test IA invalide.');
  let minuteur;
  const verification = manager.runSequentialCheck({ slot: id });
  const echeance = new Promise((_, rejeter) => {
    minuteur = setTimeout(() => {
      cancelSequentialCheck().catch((error) => console.warn('Annulation du test IA après expiration impossible :', error));
      rejeter(new Error(`Délai maximal de ${Math.round(timeoutMs / 1000)} s dépassé pour le test de ${id}; annulation native demandée.`));
    }, timeoutMs);
  });
  return Promise.race([verification, echeance]).finally(() => clearTimeout(minuteur));
}
export async function cancelSequentialCheck() {
  const manager = gestionnaireModeles();
  if (!manager?.cancelSequentialCheck) throw new Error('L’annulation du test natif nécessite une version Android mise à jour.');
  return manager.cancelSequentialCheck();
}
export async function activerModele(slot) {
  const id = modelIdPour(slot);
  if (!modeleInfo(id)) throw new Error('Ce modèle est archivé et n’est plus exécutable.');
  const r = runtimeLocal();
  if (!r?.activate) throw new Error('Le moteur natif GGUF est indisponible. Ouvrez l’application Android compilée avec llama.cpp.');
  return r.activate(id, paramsPourModele(id));
}
export async function desinstallerModele(slot) {
  const id = modelIdPour(slot);
  const r = runtimeLocal();
  if (r?.uninstall) return r.uninstall(id);
  const manager = gestionnaireModeles();
  if (manager?.uninstallModel) return manager.uninstallModel({ slot: id });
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
 * Les images restent locales et sont converties en JPEG base64 uniquement pour le pont Capacitor.
 * Aucune clé ni requête réseau n'est utilisée.
 */
export async function analyserInventaireLocal({ images, stock, ingredients, emplacementId, signal, onEtape = () => {} }) {
  if (!emplacementId) throw new Error('Choisissez une zone de stockage avant de lancer la photo.');
  if (!Array.isArray(images) || !images.length) throw new Error('Ajoutez au moins une photo.');
  const r = runtimeLocal();
  if (!r?.load || !r?.unload || !r?.runVision || !r?.runAnalysis) {
    throw new Error('Moteur IA local absent. Installez l’application Android avec son runtime GGUF pour analyser les photos hors ligne.');
  }
  const modelId = modeleActif();
  const params = paramsPourModele(modelId);
  let brut;
  onEtape('chargement-modele');
  verifierAnnulation(signal);
  await r.load(modelId, { ...params, ...(signal ? { signal } : {}) });
  try {
    onEtape('vision-ocr');
    brut = validerVision(await r.runVision({ images, emplacementId, signal, schema: 'cm.vision.v1', instruction: 'Ne décris que les éléments réellement visibles. N’invente jamais le contenu opaque ou caché.' }));
    if (signal?.aborted) throw new DOMException('Analyse annulée', 'AbortError');
    onEtape('analyse-structuration');
    const resultat = await r.runAnalysis({ vision: brut, images, stock, ingredients, emplacementId, signal, schema: 'cm.inventory.v1', instruction: 'Déduplique avec le stock fourni. Ne crée jamais de quantité si elle est inconnue. Signale les incertitudes.' });
    return { vision: brut, articles: validerAnalyse(resultat, brut), emplacementId };
  } finally {
    await r.unload(modelId);
  }
}

// Stub déterministe destiné aux tests et à la prévisualisation web, jamais activé par défaut.
export function creerRuntimeStub({ vision = [], analyse = null } = {}) {
  const journal = [];
  let charge = null;
  return {
    journal,
    async load(id, params) { if (charge) throw new Error('Deux modèles ne peuvent pas être chargés simultanément.'); charge = id; journal.push(['load', id, params]); },
    async unload(id) { if (charge !== id) throw new Error('Déchargement du mauvais modèle.'); journal.push(['unload', id]); charge = null; },
    async runVision() { if (!charge) throw new Error('Aucun modèle chargé.'); return vision; },
    async runAnalysis(input) { if (!charge) throw new Error('Aucun modèle chargé.'); return analyse ?? { articles: input.vision.map((x) => ({ nom: x.libelle_brut, confiance_pm: x.confiance_pm })) }; },
    isInstalled: () => true, isActive: (id) => charge === id,
  };
}
