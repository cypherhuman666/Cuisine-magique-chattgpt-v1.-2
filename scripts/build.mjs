// Assemble dist/ : uniquement les fichiers publiés (pas de tests, pas de node_modules).
// Le service worker reçoit un identifiant de version propre à chaque commit (cache renouvelé à chaque publication).
import { rmSync, mkdirSync, cpSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
const root = new URL('../', import.meta.url);
for (const f of ['vendor/sql-wasm.js', 'vendor/sql-wasm.wasm', 'vendor/capacitor.js']) {
  if (!existsSync(new URL(f, root))) {
    console.error(`Publication interrompue : ${f} est absent. Exécutez « npm install » puis « npm run vendor » avant le build.`);
    process.exit(1);
  }
}
const dist = new URL('../dist/', import.meta.url);
rmSync(dist, { recursive: true, force: true });
mkdirSync(dist, { recursive: true });
for (const f of ['index.html', 'manifest.webmanifest', 'sw.js', 'css', 'js', 'migrations', 'data', 'icons', 'vendor']) {
  const src = new URL('../' + f, import.meta.url);
  if (existsSync(src)) cpSync(src, new URL(f, dist), { recursive: true });
  else console.warn('absent (ignoré) :', f);
}
const id = (process.env.GITHUB_SHA ?? String(Date.now())).slice(0, 8);
const sw = new URL('sw.js', dist);
writeFileSync(sw, readFileSync(sw, 'utf8').replace(/const VERSION = '[^']*';/, `const VERSION = 'cm-${id}';`));
writeFileSync(new URL('.nojekyll', dist), '');
console.log('dist/ prêt, version du cache : cm-' + id);
