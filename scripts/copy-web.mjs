#!/usr/bin/env node
// Copy the website files into www/ for the Android app (Capacitor webDir).
import { cp, mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'www');
// Card photos are not bundled: the app loads them (and the latest
// cards.json / prices.json) from GitHub so the APK stays small.
const ITEMS = [
  'index.html', 'admin.html', 'manifest.webmanifest', 'sw.js',
  'css', 'js', 'data', 'icons',
];

await rm(OUT, { recursive: true, force: true });
await mkdir(OUT, { recursive: true });
for (const item of ITEMS) {
  await cp(path.join(ROOT, item), path.join(OUT, item), { recursive: true });
}
console.log('Copied website files to www/');
