// Smoke test de la PWA : runtime IA simulé, aucun endpoint externe.
import http from 'node:http';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_PATH ?? 'playwright');
const root = fileURLToPath(new URL('../../', import.meta.url));
const db = new DatabaseSync(':memory:');
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.sql': 'text/plain', '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
const server = http.createServer((req, res) => {
  if (req.method === 'POST' && req.url === '/__sql') {
    let body = ''; req.on('data', (c) => (body += c));
    req.on('end', () => {
      const { op, sql, params = [] } = JSON.parse(body);
      try { let rows = []; if (op === 'exec') db.exec(sql); else if (op === 'run') db.prepare(sql).run(...params); else rows = db.prepare(sql).all(...params).map((r) => ({ ...r })); res.end(JSON.stringify({ lignes: rows })); }
      catch (e) { res.end(JSON.stringify({ erreur: e.message })); }
    }); return;
  }
  const path = normalize(join(root, decodeURIComponent(req.url.split('?')[0]).replace(/\/$/, '/index.html')));
  if (!path.startsWith(root) || !existsSync(path) || !statSync(path).isFile()) { res.statusCode = 404; return res.end(); }
  res.setHeader('content-type', types[extname(path)] ?? 'application/octet-stream'); res.end(readFileSync(path));
});
await new Promise((ok) => server.listen(0, ok));
const origin = `http://localhost:${server.address().port}/`;
const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
const page = await context.newPage();
const errors = [], external = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('request', (r) => { if (!r.url().startsWith(origin)) external.push(r.url()); });
await page.route('**/vendor/sql-wasm.js', (r) => r.fulfill({ contentType: 'text/javascript', body: readFileSync(new URL('./faux-sqljs.js', import.meta.url)) }));
await page.addInitScript(() => {
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: { getUserMedia: async () => new MediaStream() },
  });
  HTMLMediaElement.prototype.play = function () {
    this.dataset.playRequested = 'true';
    return Promise.resolve();
  };
  let loaded = null;
  window.CuisineMagiqueLocalAI = {
    async load(id) { if (loaded) throw new Error('Deux modèles résidents'); loaded = id; },
    async unload(id) { if (loaded !== id) throw new Error('Mauvais modèle déchargé'); loaded = null; },
    async runVision() { if (!loaded) throw new Error('Vision non chargée'); return [{ libelle_brut: 'Lait', confiance_pm: 930, quantite_estimee: 1, unite_estimee: 'l', texte_etiquette: '1 L' }]; },
    async runAnalysis({ vision }) { if (!loaded) throw new Error('Analyse non chargée'); return { articles: [{ nom: 'Lait', ingredient_connu: 'lait', confiance_pm: vision[0].confiance_pm, quantite: { valeur: 1, unite: 'l' }, remarque: '' }] }; },
    isInstalled: () => true, isActive: (id) => loaded === id,
  };
});
const click = (selector) => page.locator(selector).first().click();
await page.goto(origin);
await page.fill('#onb-pseudo', 'Test local');
await click('[data-act="onb-valider"]');
await page.waitForSelector('text=Votre stock est vide');
await click('[data-act="photo-ouvrir"]');
await click('[data-act="photo-mode"][data-mode="live"]');
await click('[data-act="photo-live-demarrer"]');
const videoLive = page.locator('#photo-live-video');
if (!(await videoLive.evaluate((video) => video.hasAttribute('playsinline')
  && video.hasAttribute('autoplay')
  && video.muted
  && video.dataset.playRequested === 'true'
  && video.srcObject instanceof MediaStream))) {
  throw new Error('La caméra doit être rattachée à une vidéo configurée pour la lecture mobile.');
}
await click('[data-act="photo-live-arreter"]');
await click('[data-act="photo-mode"][data-mode="photo"]');
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/lS8AAAAASUVORK5CYII=', 'base64');
await page.locator('#photo-fichiers').setInputFiles({ name: 'zone.png', mimeType: 'image/png', buffer: png });
await page.waitForSelector('.vignettes img');
await click('[data-act="photo-analyser"]');
await page.waitForSelector('text=Ce que l\'IA a vu');
if (await page.locator('.liste input[type="checkbox"]:checked').count() !== 1) throw new Error('La proposition locale devrait être présélectionnée.');
await click('[data-act="photo-confirmer"]');
await page.waitForSelector('.ligne-stock');
const stock = (await page.locator('.ligne-stock .qte').first().textContent()).trim();
if (stock !== '1 l') throw new Error('Stock photo incorrect : ' + stock);
await click('[data-act="onglet"][data-k="profil"]');
const liensModeles = page.locator('a[data-ia-download]');
const urlsModeles = [
  'https://huggingface.co/openbmb/MiniCPM-V-4.7-1B-gguf/resolve/main/MiniCPM-V-4_7-1B-Q4_K_M.gguf?download=true',
  'https://huggingface.co/openbmb/MiniCPM-V-4.7-1B-gguf/resolve/main/mmproj-model-f16.gguf?download=true',
  'https://huggingface.co/ggml-org/gemma-4-E2B-it-GGUF/resolve/main/gemma-4-E2B-it-Q4_0.gguf?download=true',
  'https://huggingface.co/ggml-org/gemma-4-E2B-it-GGUF/resolve/main/mmproj-gemma-4-E2B-it-Q8_0.gguf?download=true',
];
if (await liensModeles.count() !== urlsModeles.length) throw new Error('Les quatre liens de téléchargement des modèles et projecteurs doivent apparaître dans Profil.');
for (const [i, url] of urlsModeles.entries()) {
  if (await liensModeles.nth(i).getAttribute('href') !== url) throw new Error('Un lien de téléchargement doit pointer vers le fichier GGUF attendu.');
}
const depots = page.locator('a[data-ia-fallback]');
const urlsDepots = [
  'https://huggingface.co/openbmb/MiniCPM-V-4.7-1B-gguf',
  'https://huggingface.co/ggml-org/gemma-4-E2B-it-GGUF',
];
if (await depots.count() !== urlsDepots.length) throw new Error('Chaque IA doit proposer un dépôt officiel en lien de secours.');
for (const [i, url] of urlsDepots.entries()) {
  if (await depots.nth(i).getAttribute('href') !== url) throw new Error('Un lien de secours doit pointer vers le dépôt officiel correspondant.');
}
if (external.length) throw new Error('Requête externe détectée : ' + external.join(', '));
if (errors.length) throw new Error('Erreurs navigateur : ' + errors.join(' | '));
console.log('OK : PWA, photo locale, pipeline séquentiel simulé, validation RG-20, zéro requête externe.');
await browser.close(); server.close();
