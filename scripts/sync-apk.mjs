#!/usr/bin/env node
// Copy the built APK to apk/PokemonCardsScanner.apk and rewrite
// apk/version.json so in-app updates point at this build.
import { copyFile, mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BUILT = path.join(ROOT, 'android/app/build/outputs/apk/debug/app-debug.apk');
const OUT_DIR = path.join(ROOT, 'apk');
const OUT_APK = path.join(OUT_DIR, 'PokemonCardsScanner.apk');
const OUT_MANIFEST = path.join(OUT_DIR, 'version.json');
const APK_FILE = 'apk/PokemonCardsScanner.apk';

const gradle = await readFile(path.join(ROOT, 'android/app/build.gradle'), 'utf8');
const codeMatch = gradle.match(/^\s*versionCode\s+(\d+)\s*$/m);
const nameMatch = gradle.match(/^\s*versionName\s+"([^"]+)"\s*$/m);
if (!codeMatch || !nameMatch) {
  console.error('Could not find versionCode / versionName in android/app/build.gradle');
  process.exit(1);
}
const versionCode = Number(codeMatch[1]);
const versionName = nameMatch[1];

try {
  await stat(BUILT);
} catch {
  console.error('Built APK not found: ' + path.relative(ROOT, BUILT));
  console.error('Run the Gradle build first.');
  process.exit(1);
}

let oldCode = 0;
try {
  const old = JSON.parse(await readFile(OUT_MANIFEST, 'utf8'));
  oldCode = Number(old.versionCode || 0);
} catch { /* no manifest yet */ }
if (versionCode <= oldCode) {
  console.error(`versionCode ${versionCode} is not higher than the published build ${oldCode}.`);
  console.error('Raise versionCode / versionName in android/app/build.gradle first so the app sees the update.');
  process.exit(1);
}

await mkdir(OUT_DIR, { recursive: true });
await copyFile(BUILT, OUT_APK);
const bytes = await readFile(OUT_APK);
const sha256 = createHash('sha256').update(bytes).digest('hex');
const manifest = {
  versionCode,
  versionName,
  apkFile: APK_FILE,
  size: bytes.length,
  sha256,
  updatedAt: new Date().toISOString(),
};
await writeFile(OUT_MANIFEST, JSON.stringify(manifest, null, 2) + '\n');
console.log(`Copied ${bytes.length} bytes to ${APK_FILE}`);
console.log(`Updated apk/version.json: ${versionName} (build ${versionCode}), sha256 ${sha256}`);
