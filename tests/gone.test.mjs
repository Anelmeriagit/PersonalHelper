// Удалённый аккаунт: cookie на другом устройстве ещё подписана и не истекла, но записывать по ней ничего нельзя.
// Запуск: node --import ./tests/register.mjs --test "tests/*.test.mjs"
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { __reset, __keys } from './redis.mjs';
import { mockReq, mockRes, setEnv, sessionCookie } from './helpers.mjs';

setEnv();
const acc = await import('../api/_acc.js');
const lib = await import('../api/_lib.js');
const h = {};
for (const n of ['data', 'wifi', 'agent', 'custom', 'recurring', 'tglink', 'push']) h[n] = (await import('../api/' + n + '.js')).default;

beforeEach(() => { __reset(); setEnv(); process.env.VAPID_PUBLIC_KEY = ''; });

const WRITES = [
  ['data', 'PUT', { parts: { custom: { base: 0, value: ['x'] } } }],
  ['wifi', 'PUT', { add: true, ssid: 'n', security: 'nopass' }],
  ['wifi', 'DELETE'],
  ['agent', 'PUT', { rows: [{ app: 'edge', h: 1, m: 0 }] }],
  ['custom', 'POST', { date: '2099-01-01', slot: 'h10', text: 't' }],
  ['custom', 'DELETE', undefined, { id: 'aaaaaaaaaaaa' }],
  ['recurring', 'POST', { days: [3], slot: 'h10', text: 't' }],
  ['tglink', 'POST'],
  ['tglink', 'DELETE'],
];

test('после удаления аккаунта старая cookie ничего не пишет: 401 и снятие cookie', async () => {
  const cookie = await sessionCookie(acc, lib, 'gone');
  await acc.deleteAccount((await acc.googleAccount('sub-gone', '', 100)).id);
  const before = __keys().sort();
  for (const [name, method, body, query] of WRITES) {
    const res = mockRes();
    await h[name](mockReq({ method, body, query, headers: { cookie, 'content-type': 'application/json' } }), res);
    assert.equal(res.statusCode, 401, name + ' ' + method);
    assert.match(String(res.headers['set-cookie']), /Max-Age=0/, name + ' ' + method);
  }
  assert.deepEqual(__keys().sort(), before);
});

test('ссылка привязки Telegram, выданная до удаления аккаунта, не привязывает', async () => {
  const id = (await acc.googleAccount('sub-tg', '', 100)).id;
  const { token } = await acc.createLinkToken(id);
  await acc.deleteAccount(id);
  assert.deepEqual(await acc.bindTelegram(token, { id: 5 }, 501), { error: 'bad' });
  assert.ok(!__keys().some((k) => k.startsWith('tg')));
});
