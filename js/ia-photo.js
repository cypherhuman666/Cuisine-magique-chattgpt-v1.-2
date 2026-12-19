// Compatibilité historique : cette couche ne contient plus aucun appel réseau ni API Claude.
export { analyserInventaireLocal as analyserPhotos, SLOTS as MODELES, creerRuntimeStub, definirRuntimeLocal, statutModele, configurerModele, installerModele, activerModele, desinstallerModele } from './ia-adaptateur.js';
export const UNITE_ID = { piece: 'unite-piece', g: 'unite-g', kg: 'unite-kg', ml: 'unite-ml', cl: 'unite-cl', l: 'unite-l' };

const UNITES_VALIDES = ['piece', 'g', 'kg', 'ml', 'cl', 'l'];
const borne = (n, min, max) => Math.min(max, Math.max(min, n));
function validerArticle(x) {
  if (!x || typeof x !== 'object') return null;
  const nom = String(x.nom ?? x.libelle_brut ?? '').trim().slice(0, 100);
  if (!nom) return null;
  const c = Number(x.confiance_pm ?? (Number(x.confiance) * 10));
  const confiance_pm = Number.isFinite(c) ? borne(Math.round(c), 0, 950) : 300;
  const v = Number(x.quantite?.valeur);
  const u = String(x.quantite?.unite ?? '').toLowerCase();
  const quantite = Number.isFinite(v) && v > 0 && v < 100000 && UNITES_VALIDES.includes(u) ? { valeur: v, unite: u } : null;
  return { nom, ingredient_connu: x.ingredient_connu ? String(x.ingredient_connu).trim().slice(0, 80) : null, confiance_pm, quantite,
    remarque: String(x.remarque ?? '').slice(0, 140), texteEtiquette: x.texte_etiquette ?? null, dateLimiteLue: x.date_limite_lue ?? null };
}
export function extraireArticles(texte) {
  const t = String(texte ?? '').trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '').trim();
  let data;
  try { data = JSON.parse(t); } catch {
    const a = t.indexOf('{'), b = t.lastIndexOf('}');
    if (a >= 0 && b > a) { try { data = JSON.parse(t.slice(a, b + 1)); } catch { /* JSON invalide */ } }
    if (!data) { const x = t.indexOf('['), y = t.lastIndexOf(']'); if (x >= 0 && y > x) { try { data = JSON.parse(t.slice(x, y + 1)); } catch { /* JSON invalide */ } } }
  }
  const liste = Array.isArray(data) ? data : data?.articles;
  if (!Array.isArray(liste)) throw new Error('La réponse de l’IA est illisible.');
  const vus = new Set(), sortie = [];
  for (const x of liste) { const a = validerArticle(x); if (!a || vus.has(a.nom.toLowerCase())) continue; vus.add(a.nom.toLowerCase()); sortie.push(a); if (sortie.length >= 100) break; }
  return sortie;
}
export const construirePrompt = (nomsConnus) => `Référentiel local des ingrédients : ${JSON.stringify(nomsConnus.slice(0, 300))}. Retourne uniquement un JSON {"articles":[]} et n’invente aucune information non visible.`;
