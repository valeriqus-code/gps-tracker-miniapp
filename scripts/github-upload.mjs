#!/usr/bin/env node
// Выгружает файлы проекта в GitHub-репозиторий одним коммитом через Git Data API (без git).
//
// Токен берётся из GITHUB_TOKEN / GH_TOKEN или из файла %USERPROFILE%\.config\github_token.txt
// (путь можно переопределить переменной GITHUB_TOKEN_FILE). Токену нужно право
// Contents: Read and write на репозиторий.
//
// Использование:
//   node scripts/github-upload.mjs "Сообщение коммита"
//   node scripts/github-upload.mjs "Сообщение" --repo owner/repo   (по умолчанию <login>/gps-tracker-miniapp)
//
// Секреты и служебные файлы исключаются: .dev.vars, .env, логи, node_modules, .wrangler,
// e2e/screenshots, test-results.

import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join, relative, sep, resolve, dirname } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_REPO_NAME = 'gps-tracker-miniapp';
const EXCLUDE_DIRS = new Set(['node_modules', '.wrangler', '.git', 'screenshots', 'test-results']);
const EXCLUDE_FILES = new Set(['.dev.vars', '.env', 'thumbs.db', '.ds_store']);

const args = process.argv.slice(2);
let message = '';
let repoArg = '';
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--repo') repoArg = args[++i] || '';
  else if (args[i] === '--dry-run') repoArg = repoArg; // зарезервировано
  else if (!message) message = args[i];
}
if (!message) {
  message = `Обновление файлов проекта (${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC)`;
}

const tokenFile =
  process.env.GITHUB_TOKEN_FILE || join(process.env.USERPROFILE || homedir(), '.config', 'github_token.txt');
const token = (
  process.env.GITHUB_TOKEN ||
  process.env.GH_TOKEN ||
  (existsSync(tokenFile) ? readFileSync(tokenFile, 'utf8') : '')
).trim();

if (!token) {
  console.error(`Не найден GitHub-токен: задайте GITHUB_TOKEN или создайте файл ${tokenFile}`);
  process.exit(1);
}

function walk(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) {
      if (EXCLUDE_DIRS.has(name)) continue;
      out.push(...walk(full));
    } else {
      const lower = name.toLowerCase();
      if (EXCLUDE_FILES.has(lower) || lower.endsWith('.log')) continue;
      out.push({ full, rel: relative(ROOT, full).split(sep).join('/'), size: st.size });
    }
  }
  return out;
}

async function gh(method, path, body) {
  const res = await fetch(`https://api.github.com${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'gps-tracker-deploy',
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  if (!res.ok) {
    const err = new Error(
      `GitHub API ${method} ${path} → ${res.status}: ${typeof data === 'string' ? data : JSON.stringify(data)}`,
    );
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return data;
}

let login = '';
try {
  const user = await gh('GET', '/user');
  login = user.login;
} catch (err) {
  console.error('Не удалось проверить GitHub-токен:', err.message);
  process.exit(1);
}
const [owner, name] = repoArg ? repoArg.split('/') : [login, DEFAULT_REPO_NAME];
const repoPath = `/repos/${owner}/${name}`;
console.log(`Репозиторий: ${owner}/${name}`);

// 1. Репозиторий (если его нет — создаём; для создания нужны права Administration)
let repo;
try {
  repo = await gh('GET', repoPath);
} catch (err) {
  if (err.status !== 404) throw err;
  repo = await gh('POST', '/user/repos', {
    name,
    description: 'Telegram Mini App — GPS-трекер тренировок (Cloudflare Workers + D1 + Leaflet)',
    private: false,
    has_issues: true,
    has_wiki: false,
  });
  console.log(`Создан новый репозиторий: ${repo.html_url}`);
  login = repo.owner?.login || login;
}
const branch = repo.default_branch || 'main';

// 2. Родительский коммит; пустой репозиторий инициализируем через Contents API
async function getHeadRef() {
  try {
    return await gh('GET', `${repoPath}/git/ref/heads/${branch}`);
  } catch (err) {
    if (err.status !== 409 && err.status !== 404) throw err;
    console.log('Репозиторий пуст — создаю начальный коммит…');
    await gh('PUT', `${repoPath}/contents/README.md`, {
      message: 'Initial commit',
      content: Buffer.from(`# ${name}\n`).toString('base64'),
      branch,
    });
    for (let i = 0; i < 15; i++) {
      await new Promise((r) => setTimeout(r, 1000));
      try {
        return await gh('GET', `${repoPath}/git/ref/heads/${branch}`);
      } catch { /* ветка ещё не появилась */ }
    }
    throw new Error('Не удалось получить ветку после инициализации');
  }
}
const ref = await getHeadRef();
const parentSha = ref.object.sha;
const parentCommit = await gh('GET', `${repoPath}/git/commits/${parentSha}`);

// 3. Блобы
const files = walk(ROOT);
const blobs = [];
const queue = [...files];
await Promise.all(
  Array.from({ length: 5 }, async () => {
    while (queue.length) {
      const f = queue.shift();
      const content = readFileSync(f.full).toString('base64');
      const blob = await gh('POST', `${repoPath}/git/blobs`, { content, encoding: 'base64' });
      blobs.push({ path: f.rel, mode: '100644', type: 'blob', sha: blob.sha });
    }
  }),
);
blobs.sort((a, b) => (a.path < b.path ? -1 : 1));

// 4. Дерево поверх текущего, коммит, обновление ветки
const tree = await gh('POST', `${repoPath}/git/trees`, {
  base_tree: parentCommit.tree.sha,
  tree: blobs,
});
if (tree.sha === parentCommit.tree.sha) {
  console.log('Изменений нет — коммит не создан.');
  process.exit(0);
}
const commit = await gh('POST', `${repoPath}/git/commits`, {
  message,
  tree: tree.sha,
  parents: [parentSha],
});
await gh('PATCH', `${repoPath}/git/refs/heads/${branch}`, { sha: commit.sha, force: false });
console.log(`Файлов: ${files.length}. Коммит: ${commit.sha}`);
console.log(`Коммит: ${repo.html_url}/commit/${commit.sha}`);
