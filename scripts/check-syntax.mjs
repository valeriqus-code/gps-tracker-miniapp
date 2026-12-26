#!/usr/bin/env node
// Проверяет синтаксис всех JS-файлов проекта через `node --check`.
import { readdirSync, statSync } from 'node:fs';
import { join, extname } from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const dirs = ['src', 'public/js', 'scripts', 'test', 'e2e'];
const files = [];

function walk(dir) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full);
    else if (['.js', '.mjs'].includes(extname(name))) files.push(full);
  }
}

for (const dir of dirs) {
  try {
    walk(join(root, dir));
  } catch { /* папки может не быть */ }
}

let failed = 0;
for (const file of files) {
  try {
    execFileSync(process.execPath, ['--check', file], { stdio: 'pipe' });
  } catch (err) {
    failed += 1;
    console.error('SYNTAX ERROR:', file);
    console.error(err.stderr?.toString() || err.message);
  }
}

console.log(`Проверено файлов: ${files.length}, ошибок: ${failed}`);
process.exit(failed ? 1 : 0);
