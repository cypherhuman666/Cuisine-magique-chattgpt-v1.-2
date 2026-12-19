// Copie les runtimes locaux nécessaires pour que l'application fonctionne hors ligne sans CDN.
import { mkdirSync, copyFileSync, existsSync } from 'node:fs';
const sqlSrc = new URL('../node_modules/sql.js/dist/', import.meta.url);
const capacitorSrc = new URL('../node_modules/@capacitor/core/dist/', import.meta.url);
const dst = new URL('../vendor/', import.meta.url);
if (!existsSync(new URL('sql-wasm.js', sqlSrc)) || !existsSync(new URL('capacitor.js', capacitorSrc))) {
	console.error('Dépendances runtime absentes : lancez d\'abord « npm install ».');
	process.exit(1);
}
mkdirSync(dst, { recursive: true });
for (const [source, files] of [[sqlSrc, ['sql-wasm.js', 'sql-wasm.wasm']], [capacitorSrc, ['capacitor.js']]]) {
	for (const file of files) {
		copyFileSync(new URL(file, source), new URL(file, dst));
		console.log('copié', 'vendor/' + file);
	}
}
