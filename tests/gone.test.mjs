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

const auth = (await import('../api/auth.js')).default;
const reminders = (await import('../api/reminders.js')).default;
const call = async (handler, cookie, method, body) => {
  const res = mockRes();
  await handler(mockReq({ method, body, headers: { cookie, 'content-type': 'application/json' } }), res);
  return res;
};

test('«Выйти на всех устройствах»: прежние cookie не читают и не пишут, подписки пушей удалены, новый вход работает', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-10-14T09:00:00Z') });
  const cookie = await sessionCookie(acc, lib, 'all');
  const other = await sessionCookie(acc, lib, 'other');
  const id = (await acc.googleAccount('sub-all', '', 100)).id;
  assert.equal((await call(h.data, cookie, 'GET')).statusCode, 200);
  t.mock.timers.tick(1000);
  const out = await call(auth, cookie, 'POST', { action: 'logout-all' });
  assert.equal(out.statusCode, 200);
  assert.match(String(out.headers['set-cookie']), /Max-Age=0/);
  for (const handler of [h.data, h.wifi, h.agent, h.tglink, reminders]) {
    const res = await call(handler, cookie, 'GET');
    assert.equal(res.statusCode, 401);
    assert.equal(res.headers['x-session'], 'ended');
  }
  assert.equal((await call(auth, cookie, 'POST', { action: 'me' })).statusCode, 401);
  assert.ok(!__keys().includes('push:' + id));
  assert.equal((await call(h.data, other, 'GET')).statusCode, 200, 'чужая сессия не задета');
  t.mock.timers.tick(1000);
  const fresh = lib.makeCookie(id).split(';')[0];
  assert.equal((await call(h.data, fresh, 'GET')).statusCode, 200);
});
