// Orchestrateur local : les deux modèles ne sont jamais résidents simultanément.
// Le runtime Android llama.cpp est exposé par Capacitor. Aucun appel réseau d'inférence n'est effectué ici.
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
      async load(id) { return plugin.load({ id }); },
      async activate(id) { return plugin.load({ id }); },
      async unload(id) { return plugin.unload({ id }); },
      async cancelOperation() { return plugin.cancelOperation(); },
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
          const encodedImage = await imageBase64(image);
          verifierAnnulation(input.signal);
          const result = await operationAvecAnnulation(
            plugin.runVision({ prompt, image: encodedImage }), plugin, input.signal);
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
        const result = await operationAvecAnnulation(plugin.runAnalysis({ prompt }), plugin, input.signal);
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

function operationAvecAnnulation(operation, plugin, signal) {
  if (!signal) return operation;
  const annuler = () => {
    plugin.cancelOperation().catch((error) => console.error('Échec de l’annulation native :', error));
  };
  if (signal.aborted) {
    annuler();
    return Promise.reject(new DOMException('Analyse annulée', 'AbortError'));
  }
  signal.addEventListener('abort', annuler, { once: true });
  return operation.finally(() => signal.removeEventListener('abort', annuler));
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
export const modeleConfigure = (slot) => lire(CLE + slot) || SLOTS[slot]?.id;
export function configurerModele(slot, id) {
  if (!SLOTS[slot] || typeof id !== 'string' || !id.trim()) throw new Error('Configuration de modèle invalide.');
  ecrire(CLE + slot, id.trim());
}
export async function statutModele(slot) {
  if (!SLOTS[slot]) throw new Error('Slot IA invalide.');
  const r = runtimeLocal();
  const id = modeleConfigure(slot);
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
  if (!SLOTS[slot]) throw new Error('Slot IA invalide.');
  const r = runtimeLocal();
  const id = modeleConfigure(slot);
  if (r?.install) return r.install(id, onProgress);
  const manager = gestionnaireModeles();
  if (manager?.downloadModel) {
    const config = SLOTS[slot];
    await manager.downloadModel({ slot: id, url: config.urlModele, expectedSize: 0 });
    await manager.downloadModel({ slot: id, url: config.urlProjecteur, expectedSize: 0 });
    return manager.checkModelsStatus();
  }
  const plugin = installateurNatif();
  if (!plugin?.install) throw new Error('Le téléchargement natif des modèles est disponible uniquement dans la coque Android.');
  return plugin.install({ id });
}
export async function importerModeleDepuisFichiers(slot) {
  if (!SLOTS[slot]) throw new Error('Slot IA invalide.');
  const manager = gestionnaireModeles();
  if (manager?.selectModelDocument && manager?.importModelFromUri) {
    const id = modeleConfigure(slot);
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
  return plugin.importFromFiles({ id: modeleConfigure(slot) });
}
export async function runSequentialCheck(slot) {
  if (!SLOTS[slot]) throw new Error('Slot IA invalide.');
  const manager = gestionnaireModeles();
  if (!manager?.runSequentialCheck) throw new Error('Le test natif des modèles est disponible uniquement dans l’application Android mise à jour.');
  return manager.runSequentialCheck({ slot: modeleConfigure(slot) });
}
export async function annulerTestModele() {
  const manager = gestionnaireModeles();
  if (!manager?.cancelSequentialCheck) throw new Error('L’annulation du test natif est indisponible dans cette version Android.');
  return manager.cancelSequentialCheck();
}
export async function ecouterProgressionTest(callback) {
  const manager = gestionnaireModeles();
  return manager?.addListener ? manager.addListener('checkProgress', callback) : null;
}
export async function activerModele(slot) {
  if (!SLOTS[slot]) throw new Error('Slot IA invalide.');
  const r = runtimeLocal();
  if (!r?.activate) throw new Error('Le moteur natif GGUF est indisponible. Ouvrez l’application Android compilée avec llama.cpp.');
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
  const visionId = modeleConfigure('vision');
  const analyseId = modeleConfigure('analyse');
  let brut;
  onEtape('chargement-vision');
  verifierAnnulation(signal);
  await r.load(visionId, { signal });
  try {
    onEtape('vision-ocr');
    brut = validerVision(await r.runVision({ images, emplacementId, signal, schema: 'cm.vision.v1', instruction: 'Ne décris que les éléments réellement visibles. N’invente jamais le contenu opaque ou caché.' }));
  } finally {
    await r.unload(visionId);
  }
  if (signal?.aborted) throw new DOMException('Analyse annulée', 'AbortError');
  onEtape('chargement-analyse');
  verifierAnnulation(signal);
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
