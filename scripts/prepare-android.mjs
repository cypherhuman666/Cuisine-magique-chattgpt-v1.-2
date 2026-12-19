import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const androidRoot = resolve(process.argv[2] ?? join(root, 'android'));
const appRoot = join(androidRoot, 'app', 'src', 'main');
const javaRoot = join(appRoot, 'java');

function findMainActivity(dir) {
  if (!existsSync(dir)) return null;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      const found = findMainActivity(path);
      if (found) return found;
    } else if (entry.name === 'MainActivity.java') return path;
  }
  return null;
}

const activityPath = findMainActivity(javaRoot);
if (!activityPath) throw new Error(`MainActivity.java absent sous ${javaRoot}; exécutez d’abord « npx cap add android ».`);

const pluginPackage = 'fr.cuisinemagique.app.nativeai';
const pluginSource = join(root, 'native', 'android', 'LocalModelInstallerPlugin.java');
const pluginTarget = join(javaRoot, ...pluginPackage.split('.'), 'LocalModelInstallerPlugin.java');
if (!existsSync(pluginSource)) throw new Error(`Source du plugin natif absente : ${pluginSource}`);
mkdirSync(dirname(pluginTarget), { recursive: true });
cpSync(pluginSource, pluginTarget);

let activity = readFileSync(activityPath, 'utf8');
const importLine = `import ${pluginPackage}.LocalModelInstallerPlugin;`;
if (!activity.includes(importLine)) {
  activity = activity.replace(/(package [\w.]+;\s*)/, `$1\n${importLine}\n`);
}
if (!activity.includes('LocalModelInstallerPlugin.class')) {
  const onCreate = /(public\s+void\s+onCreate\s*\([^)]*\)\s*\{)/;
  if (onCreate.test(activity)) {
    activity = activity.replace(onCreate, '$1\n        registerPlugin(LocalModelInstallerPlugin.class);');
  } else {
    const declaration = /(public\s+class\s+MainActivity\s+extends\s+BridgeActivity\s*\{)/;
    if (!declaration.test(activity)) throw new Error(`Structure MainActivity non reconnue : ${activityPath}`);
    activity = activity.replace(declaration, '$1\n    @Override\n    public void onCreate(android.os.Bundle savedInstanceState) {\n        registerPlugin(LocalModelInstallerPlugin.class);\n        super.onCreate(savedInstanceState);\n    }\n');
  }
  writeFileSync(activityPath, activity);
}

const manifestPath = join(appRoot, 'AndroidManifest.xml');
if (!existsSync(manifestPath)) throw new Error(`AndroidManifest.xml absent : ${manifestPath}`);
let manifest = readFileSync(manifestPath, 'utf8');
if (!manifest.includes('android.permission.INTERNET')) {
  manifest = manifest.replace('</manifest>', '    <uses-permission android:name="android.permission.INTERNET" />\n</manifest>');
  writeFileSync(manifestPath, manifest);
}
