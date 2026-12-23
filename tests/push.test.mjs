// Пуши для напоминаний: api/_push.js (шифрование, VAPID, подписки), api/push.js и рассылка cron по двум каналам.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { __reset, __keys } from './redis.mjs';
import { setEnv, mockReq, mockRes, pinMsk, linkUser, sessionCookie } from './helpers.mjs';

setEnv();
process.env.CRON_SECRET = 'cron-secret';
process.env.TELEGRAM_BOT_TOKEN = '1:test';
const keys = crypto.createECDH('prime256v1'); keys.generateKeys();
process.env.VAPID_PUBLIC_KEY = keys.getPublicKey().toString('base64url');
process.env.VAPID_PRIVATE_KEY = Buffer.concat([Buffer.alloc(32), keys.getPrivateKey()]).subarray(-32).toString('base64url');

const acc = await import('../api/_acc.js');
const lib = await import('../api/_lib.js');
const rem = await import('../api/_rem.js');
const push = await import('../api/_push.js');
const api = (await import('../api/push.js')).default;
const cron = (await import('../api/cron.js')).default;
const { rebuildDue } = await import('../api/_reindex.js');

const device = (name) => {
  const e = crypto.createECDH('prime256v1'); e.generateKeys();
  const auth = crypto.randomBytes(16);
  return { ecdh: e, auth, sub: { endpoint: 'https://fcm.googleapis.com/fcm/send/' + name, keys: { p256dh: e.getPublicKey().toString('base64url'), auth: auth.toString('base64url') } } };
};
// Расшифровка на стороне браузера (RFC 8291), написана отдельно от encrypt.
function decrypt(dev, body) {
  const salt = body.subarray(0, 16), n = body[20], asPub = body.subarray(21, 21 + n), data = body.subarray(21 + n);
  const h = (s, ikm, info, len) => Buffer.from(crypto.hkdfSync('sha256', ikm, s, info, len));
  const ikm = h(dev.auth, dev.ecdh.computeSecret(asPub), Buffer.concat([Buffer.from('WebPush: info\0'), dev.ecdh.getPublicKey(), asPub]), 32);
  const d = crypto.createDecipheriv('aes-128-gcm', h(salt, ikm, 'Content-Encoding: aes128gcm\0', 16), h(salt, ikm, 'Content-Encoding: nonce\0', 12));
  d.setAuthTag(data.subarray(-16));
  const plain = Buffer.concat([d.update(data.subarray(0, -16)), d.final()]);
  assert.equal(plain.at(-1), 2);
  return JSON.parse(plain.subarray(0, -1).toString());
}
// fetch: служба пушей и Telegram. status.push / status.tg задают ответы.
function mockNet(t, status = {}) {
  const out = { push: [], tg: [] };
  t.mock.method(globalThis, 'fetch', async (url, o) => {
    if (String(url).includes('api.telegram.org')) {
      out.tg.push(JSON.parse(o.body));
      return new Response(JSON.stringify(status.tg === 500 ? { ok: false, description: 'boom' } : { ok: true, result: {} }), { status: status.tg || 200 });
    }
    out.push.push({ url: String(url), headers: o.headers, body: o.body });
    return new Response(null, { status: status.push || 201 });
  });
  return out;
}
const call = async (cookie, method, body) => {
  const res = mockRes();
  await api(mockReq({ method, headers: { cookie, 'content-type': 'application/json' }, body }), res);
  return res;
};
const run = async () => { const res = mockRes(); await cron(mockReq({ headers: { authorization: 'Bearer cron-secret' }, query: {} }), res); return res; };
const addReminder = (id) => rem.mutateRem(id, (r) => { r.custom.push({ id: 'aaaaaaaaaaaa', date: '2026-10-14', slot: 'h14', text: 'Полить цветы', on: true, sent: false }); });
const sentMark = async (id) => (await rem.readRem(id)).rem.custom[0].sent;

test('cleanSub: только https известных служб пушей и ключи правильной длины', () => {
  const { sub } = device('a');
  assert.ok(push.cleanSub(sub));
  for (const endpoint of ['http://fcm.googleapis.com/x', 'https://evil.example/x', 'https://fcm.googleapis.com.evil.example/x', 'https://127.0.0.1/x', 'https://fcm.googleapis.com:8443/x']) assert.equal(push.cleanSub({ ...sub, endpoint }), null, endpoint);
  assert.equal(push.cleanSub({ ...sub, keys: { ...sub.keys, auth: 'AAAA' } }), null);
});

test('подписка, повтор, переход устройства к другому аккаунту, отписка', async () => {
  __reset();
  const a = await sessionCookie(acc, lib, 'a'), b = await sessionCookie(acc, lib, 'b');
  const d = device('one');
  assert.equal((await call(a, 'POST', { subscription: d.sub })).statusCode, 200);
  assert.deepEqual((await call(a, 'POST', { subscription: d.sub })).body.endpoints, [d.sub.endpoint]);
  assert.deepEqual((await call(b, 'POST', { subscription: d.sub })).body.endpoints, [d.sub.endpoint]);
  assert.deepEqual((await call(a, 'GET')).body.endpoints, []);
  assert.deepEqual((await call(b, 'DELETE', { endpoint: d.sub.endpoint })).body.endpoints, []);
  assert.deepEqual(__keys().filter((k) => k.startsWith('push')), []);
  assert.equal((await call('', 'GET')).statusCode, 401);
});

test('не больше MAX_SUBS устройств', async () => {
  __reset();
  const a = await sessionCookie(acc, lib, 'a');
  let r;
  for (let i = 0; i < push.MAX_SUBS + 2; i++) r = await call(a, 'POST', { subscription: device('d' + i).sub });
  assert.equal(r.body.endpoints.length, push.MAX_SUBS);
  assert.equal(__keys().filter((k) => k.startsWith('pushe:')).length, push.MAX_SUBS);
});

test('cron: без Telegram напоминание уходит пушем, тело расшифровывается, подпись VAPID верна', async (t) => {
  __reset(); pinMsk(t, 14, 30);
  const id = (await acc.googleAccount('sub-p', '', 100)).id;
  await addReminder(id);
  const d = device('p');
  await push.addSub(id, push.cleanSub(d.sub));
  const net = mockNet(t);
  const r = await run();
  assert.deepEqual([r.statusCode, r.body.sent, r.body.pushed, r.body.nolink, net.tg.length], [200, 1, 1, 0, 0]);
  assert.deepEqual(decrypt(d, net.push[0].body), { title: 'Напоминание', body: 'Полить цветы', url: '/#reminders' });
  const [, jwt] = /^vapid t=([^,]+), k=/.exec(net.push[0].headers.Authorization);
  const [h, p, s] = jwt.split('.');
  const pub = keys.getPublicKey();
  const pk = crypto.createPublicKey({ format: 'jwk', key: { kty: 'EC', crv: 'P-256', x: pub.subarray(1, 33).toString('base64url'), y: pub.subarray(33).toString('base64url') } });
  assert.ok(crypto.verify('sha256', Buffer.from(h + '.' + p), { key: pk, dsaEncoding: 'ieee-p1363' }, Buffer.from(s, 'base64url')));
  assert.equal(JSON.parse(Buffer.from(p, 'base64url')).aud, 'https://fcm.googleapis.com');
  assert.equal(await sentMark(id), true);
  assert.equal((await run()).body.sent, 0); // без повторов
});

test('cron: оба канала; мёртвая подписка удаляется, Telegram получает своё', async (t) => {
  __reset(); pinMsk(t, 14, 30);
  const id = await linkUser(acc, 'q', { id: 7 });
  await addReminder(id);
  await push.addSub(id, push.cleanSub(device('q').sub));
  const net = mockNet(t, { push: 410 });
  const r = await run();
  assert.deepEqual([r.statusCode, r.body.sent, r.body.failed, net.tg.length, net.push.length], [200, 1, 0, 1, 1]);
  assert.deepEqual(await push.getSubs(id), []);
});

test('cron: сбой пуша без Telegram снимает отметку, повтор отправляет', async (t) => {
  __reset(); pinMsk(t, 14, 30);
  const id = (await acc.googleAccount('sub-f', '', 100)).id;
  await addReminder(id);
  await push.addSub(id, push.cleanSub(device('f').sub));
  const status = { push: 500 };
  mockNet(t, status);
  const r = await run();
  assert.deepEqual([r.statusCode, r.body.sent, r.body.failed], [502, 0, 1]);
  assert.equal(await sentMark(id), false);
  status.push = 201;
  assert.equal((await run()).body.sent, 1);
});

test('перестройка индекса учитывает аккаунт только с пушами; удаление аккаунта чистит подписки', async (t) => {
  __reset(); pinMsk(t, 10, 0);
  const id = (await acc.googleAccount('sub-r', '', 100)).id;
  await addReminder(id);
  await push.addSub(id, push.cleanSub(device('r').sub));
  const st = await rebuildDue();
  assert.deepEqual([st.accounts, st.drop], [1, 0]);
  await acc.deleteAccount(id);
  assert.deepEqual(__keys().filter((k) => k.startsWith('push')), []);
});

test('без ключей VAPID: GET отдаёт пустой ключ, подписаться нельзя', async () => {
  __reset();
  const a = await sessionCookie(acc, lib, 'n');
  const saved = process.env.VAPID_PUBLIC_KEY;
  delete process.env.VAPID_PUBLIC_KEY;
  try {
    assert.deepEqual((await call(a, 'GET')).body, { key: '', endpoints: [] });
    assert.equal((await call(a, 'POST', { subscription: device('n').sub })).statusCode, 503);
  } finally { process.env.VAPID_PUBLIC_KEY = saved; }
});
