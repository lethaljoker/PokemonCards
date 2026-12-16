#!/usr/bin/env node
// Raise versionCode and the patch versionName before an APK build, so each
// build published for in-app updates has a new version.
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const GRADLE = path.join(ROOT, 'android/app/build.gradle');

const gradle = await readFile(GRADLE, 'utf8');
const codeMatch = gradle.match(/^(\s*versionCode\s+)(\d+)\s*$/m);
const nameMatch = gradle.match(/^(\s*versionName\s+)"([^"]+)"\s*$/m);
if (!codeMatch || !nameMatch) {
  console.error('Could not find versionCode / versionName in android/app/build.gradle');
  process.exit(1);
}

const oldCode = Number(codeMatch[2]);
const oldName = nameMatch[2];
const newCode = oldCode + 1;
const parts = oldName.split('.');
const last = parts.length - 1;
if (/^\d+$/.test(parts[last])) parts[last] = String(Number(parts[last]) + 1);
else parts.push('1');
const newName = parts.join('.');

const nextGradle = gradle
  .replace(codeMatch[0], `${codeMatch[1]}${newCode}`)
  .replace(nameMatch[0], `${nameMatch[1]}"${newName}"`);
await writeFile(GRADLE, nextGradle);

// Keep the npm version in step with the app version.
for (const rel of ['package.json', 'package-lock.json']) {
  try {
    const file = path.join(ROOT, rel);
    const json = JSON.parse(await readFile(file, 'utf8'));
    if (json.version) json.version = newName;
    if (json.packages && json.packages[''] && json.packages[''].version) {
      json.packages[''].version = newName;
    }
    await writeFile(file, JSON.stringify(json, null, 2) + '\n');
  } catch { /* optional */ }
}

console.log(`Android version: ${oldName} (build ${oldCode}) -> ${newName} (build ${newCode})`);
