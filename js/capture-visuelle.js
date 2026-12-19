// Outils purs de sélection d'images pour l'inventaire vidéo.
export function instantsVideo(duree, maximum = 8, intervalle = 1.5) {
  const d = Number(duree);
  if (!Number.isFinite(d) || d <= 0) return [];
  const fin = Math.max(0, d - 0.15);
  const pas = Math.max(0.5, Number(intervalle) || 1.5);
  const bruts = [];
  for (let t = 0.15; t <= fin && bruts.length < maximum; t += pas) bruts.push(Number(t.toFixed(2)));
  if (!bruts.length) bruts.push(Math.min(d / 2, fin));
  return bruts;
}

// Signature compacte 8x8 en niveaux de gris. Elle sert uniquement à écarter
// des images presque identiques, pas à reconnaître les produits.
export function signatureVisuelle(imageData) {
  const { data, width, height } = imageData;
  const sortie = [];
  for (let gy = 0; gy < 8; gy++) for (let gx = 0; gx < 8; gx++) {
    const x = Math.min(width - 1, Math.floor((gx + 0.5) * width / 8));
    const y = Math.min(height - 1, Math.floor((gy + 0.5) * height / 8));
    const i = (y * width + x) * 4;
    sortie.push(Math.round(data[i] * 0.299 + data[i + 1] * 0.587 + data[i + 2] * 0.114));
  }
  return sortie;
}

export function imagesAssezDifferentes(a, b, seuil = 12) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length || !a.length) return true;
  let ecart = 0;
  for (let i = 0; i < a.length; i++) ecart += Math.abs(a[i] - b[i]);
  return ecart / a.length >= seuil;
}
