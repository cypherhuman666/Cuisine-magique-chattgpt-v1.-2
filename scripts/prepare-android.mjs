import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const androidRoot = resolve(process.argv[2] ?? join(root, 'android'));
const llamaRoot = resolve(process.argv[3] ?? join(root, 'native', 'llama.cpp'));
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
const pluginFiles = [
  'ModelManagerPlugin.java',
  'LocalModelInstallerPlugin.java',
  'LocalModelInferencePlugin.java',
  'NativeLlama.java',
];
const pluginTargetDir = join(javaRoot, ...pluginPackage.split('.'));
mkdirSync(pluginTargetDir, { recursive: true });
for (const file of pluginFiles) {
  const source = join(root, 'native', 'android', file);
  if (!existsSync(source)) throw new Error(`Source du plugin natif absente : ${source}`);
  cpSync(source, join(pluginTargetDir, file));
}
const cppTargetDir = join(appRoot, 'cpp');
mkdirSync(cppTargetDir, { recursive: true });
for (const file of ['CMakeLists.txt', 'local_ai.cpp']) {
  const source = join(root, 'native', 'android', file);
  if (!existsSync(source)) throw new Error(`Source native absente : ${source}`);
  cpSync(source, join(cppTargetDir, file));
}
const llamaLicense = join(llamaRoot, 'LICENSE');
if (!existsSync(llamaLicense)) throw new Error(`llama.cpp absent ou sans licence : ${llamaRoot}`);
const assetsDir = join(appRoot, 'assets');
mkdirSync(assetsDir, { recursive: true });
cpSync(llamaLicense, join(assetsDir, 'llama.cpp-LICENSE.txt'));

let activity = readFileSync(activityPath, 'utf8');
const pluginClasses = ['ModelManagerPlugin', 'LocalModelInstallerPlugin', 'LocalModelInferencePlugin'];
for (const pluginClass of pluginClasses) {
  const importLine = `import ${pluginPackage}.${pluginClass};`;
  if (!activity.includes(importLine)) {
    activity = activity.replace(/(package [\w.]+;\s*)/, `$1\n${importLine}\n`);
  }
}
const missingRegistrations = pluginClasses.filter((pluginClass) => !activity.includes(`${pluginClass}.class`));
if (missingRegistrations.length) {
  const registrations = missingRegistrations.map((pluginClass) => `        registerPlugin(${pluginClass}.class);`).join('\n');
  const onCreate = /(public\s+void\s+onCreate\s*\([^)]*\)\s*\{)/;
  if (onCreate.test(activity)) {
    activity = activity.replace(onCreate, `$1\n${registrations}`);
  } else {
    const declaration = /(public\s+class\s+MainActivity\s+extends\s+BridgeActivity\s*\{)/;
    if (!declaration.test(activity)) throw new Error(`Structure MainActivity non reconnue : ${activityPath}`);
    activity = activity.replace(declaration, `$1\n    @Override\n    public void onCreate(android.os.Bundle savedInstanceState) {\n${registrations}\n        super.onCreate(savedInstanceState);\n    }\n`);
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

const gradlePath = join(androidRoot, 'app', 'build.gradle');
if (!existsSync(gradlePath)) throw new Error(`Configuration Gradle Android absente : ${gradlePath}`);
let gradle = readFileSync(gradlePath, 'utf8');
const llamaArgument = `arguments "-DLLAMA_SOURCE_DIR=${llamaRoot.replace(/\\/g, '/')}"`;
if (!gradle.includes('externalNativeBuild')) {
  gradle += `

android {
    defaultConfig {
        ndk {
            abiFilters 'arm64-v8a'
        }
        externalNativeBuild {
            cmake {
                ${llamaArgument}
            }
        }
    }
    externalNativeBuild {
        cmake {
            path file('src/main/cpp/CMakeLists.txt')
            version '3.22.1'
        }
    }
}
`;
  writeFileSync(gradlePath, gradle);
} else {
  const argumentActuel = /arguments\s+"-DLLAMA_SOURCE_DIR=[^"]+"/;
  if (argumentActuel.test(gradle)) {
    gradle = gradle.replace(argumentActuel, `arguments "-DLLAMA_SOURCE_DIR=${llamaRoot.replace(/\\/g, '/')}"`);
  } else {
    const defaultConfigCmake = /(defaultConfig\s*\{[\s\S]*?externalNativeBuild\s*\{\s*cmake\s*\{)/;
    if (!defaultConfigCmake.test(gradle)) {
      throw new Error(`Bloc defaultConfig.externalNativeBuild.cmake absent : ${gradlePath}`);
    }
    gradle = gradle.replace(defaultConfigCmake, `$1\n                ${llamaArgument}`);
  }
  writeFileSync(gradlePath, gradle);
}

const gradlePropertiesPath = join(androidRoot, 'gradle.properties');
let gradleProperties = existsSync(gradlePropertiesPath) ? readFileSync(gradlePropertiesPath, 'utf8') : '';
const limits = {
  'org.gradle.jvmargs': '-Xmx2g -XX:MaxMetaspaceSize=512m -Dfile.encoding=UTF-8',
  'org.gradle.workers.max': '2',
  'org.gradle.parallel': 'false',
};
for (const [key, value] of Object.entries(limits)) {
  const expression = new RegExp(`^${key.replaceAll('.', '\\.')}=.*$`, 'm');
  gradleProperties = expression.test(gradleProperties)
    ? gradleProperties.replace(expression, `${key}=${value}`)
    : `${gradleProperties.trimEnd()}${gradleProperties.trimEnd() ? '\n' : ''}${key}=${value}\n`;
}
writeFileSync(gradlePropertiesPath, gradleProperties);
