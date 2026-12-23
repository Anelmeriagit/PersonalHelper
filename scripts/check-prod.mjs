// Проверка боевого сайта после деплоя: только GET без входа и без секретов, ничего не меняет.
//   node scripts/check-prod.mjs                        # боевой адрес
//   node scripts/check-prod.mjs --url=https://<домен>  # другой адрес
// Файлы сайта сверяются с рабочей папкой, поэтому запускать на той ветке, которая задеплоена (main).
// Код выхода 1, если хоть одна проверка не прошла.
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const arg = process.argv.slice(2).find((a) => a.startsWith('--url='));
const site = (arg ? arg.slice(6) : 'https://yourpersonalhelper.vercel.app').replace(/\/+$/, '');
const root = fileURLToPath(new URL('..', import.meta.url));

const walk = (dir) => readdirSync(root + dir, { withFileTypes: true })
  .flatMap((e) => (e.isDirectory() ? walk(dir + '/' + e.name) : [dir + '/' + e.name]));
const files = ['index.html', 'style.css', 'theme.js', 'sw.js', 'manifest.webmanifest', ...walk('js'), ...walk('logos'), ...walk('Icons')];
const hidden = ['/PROJECT_NOTES.md', '/notes/CHECKLIST.md', '/tests/helpers.mjs', '/scripts/check-prod.mjs', '/tree.txt', '/cashback-spelling.patch'];
const closed = ['/api/data', '/api/reminders', '/api/agent', '/api/wifi', '/api/push', '/api/tglink', '/api/cron', '/api/tg-setup'];

let bad = 0, total = 0;
function check(ok, what) {
  total++;
  if (!ok) { bad++; console.log('НЕ ПРОШЛО: ' + what); }
}
const get = (path) => fetch(site + path, { redirect: 'manual', cache: 'no-store', signal: AbortSignal.timeout(15000) });

async function status(path, want) {
  try {
    const r = await get(path);
    check(r.status === want, path + ': ' + r.status + ' вместо ' + want);
  } catch (e) { check(false, path + ': ' + e.name); }
}

async function same(file) {
  try {
    const r = await get('/' + file);
    const body = Buffer.from(await r.arrayBuffer());
    check(r.status === 200 && body.equals(readFileSync(root + file)), file + (r.status === 200 ? ': отличается от рабочей папки' : ': ' + r.status));
  } catch (e) { check(false, file + ': ' + e.name); }
}

console.log('Сайт: ' + site);
for (const f of files) await same(f);
for (const p of hidden) await status(p, 404);
for (const p of closed) await status(p, 401);

console.log('Проверок: ' + total + ', не прошло: ' + bad);
process.exitCode = bad ? 1 : 0;
