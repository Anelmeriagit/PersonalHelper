// Web Push для напоминаний: подписки устройств и отправка. Без пакетов: VAPID (RFC 8292) и шифрование aes128gcm (RFC 8291) на node:crypto.
// Ключи Redis (с префиксом DB_PREFIX):
//   push:<id>      → хэш {d: {subs:[{endpoint, p256dh, auth, at}]}, v} — устройства аккаунта, не больше MAX_SUBS (старые вытесняются)
//   pushe:<хеш>    → id аккаунта: чей это endpoint (одно устройство получает напоминания только одного аккаунта)
//   pushs          → множество id аккаунтов с подписками (перестройка индекса dueq, _reindex.js)
// Переменные: VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY (base64url, создаёт scripts/gen-vapid.mjs), VAPID_SUBJECT (необязательно: mailto: или https:).
// Нет ключей — пуши выключены: ни одной лишней команды Redis, рассылка работает только в Telegram.
import crypto from 'node:crypto';
import { key, cmd, del, getDoc, putDoc } from './_db.js';

export const MAX_SUBS = 5;
const TIMEOUT_MS = 5000;
const TTL = 12 * 3600; // сколько служба пушей хранит сообщение для выключенного устройства, с
// Адрес подписки присылает клиент, а запрос по нему делает сервер: только известные службы пушей.
const HOSTS = /^(fcm\.googleapis\.com|([a-z0-9-]+\.)*push\.services\.mozilla\.com|([a-z0-9-]+\.)*notify\.windows\.com|([a-z0-9-]+\.)*push\.apple\.com)$/;
const fetchPush = (url, opts) => globalThis.fetch(url, opts);

const b64 = (b) => Buffer.from(b).toString('base64url');
const unb64 = (s) => Buffer.from(String(s || ''), 'base64url');
const vapidPub = () => String(process.env.VAPID_PUBLIC_KEY || '').trim();
const vapidPriv = () => String(process.env.VAPID_PRIVATE_KEY || '').trim();
export const pushReady = () => unb64(vapidPub()).length === 65 && unb64(vapidPriv()).length === 32;
export const publicKey = () => (pushReady() ? vapidPub() : '');

// → { endpoint, p256dh, auth } | null
export function cleanSub(s) {
  const endpoint = s && typeof s.endpoint === 'string' ? s.endpoint : '';
  if (!endpoint || endpoint.length > 1000) return null;
  let u;
  try { u = new URL(endpoint); } catch { return null; }
  if (u.protocol !== 'https:' || u.port || u.username || u.password || !HOSTS.test(u.hostname)) return null;
  const k = s.keys || s;
  const p = unb64(k.p256dh), a = unb64(k.auth);
  if (p.length !== 65 || p[0] !== 4 || a.length !== 16) return null;
  return { endpoint, p256dh: b64(p), auth: b64(a) };
}

const ownerKey = (endpoint) => key('pushe', crypto.createHash('sha256').update(endpoint).digest('hex').slice(0, 32));

export async function readSubs(id) {
  const { doc, v } = await getDoc(key('push', id));
  return { subs: doc && Array.isArray(doc.subs) ? doc.subs.filter((s) => cleanSub(s)) : [], v };
}
export const getSubs = async (id) => (pushReady() ? (await readSubs(id)).subs : []);

// fn(subs) → новый список. Запись по версии; пустой список убирает ключ и id из pushs.
async function mutateSubs(id, fn) {
  for (let i = 0; i < 4; i++) {
    const { subs, v } = await readSubs(id);
    const next = fn(subs);
    if (!next.length) { await del(key('push', id)); await cmd('SREM', key('pushs'), id); return next; }
    if ((await putDoc(key('push', id), { subs: next }, v)) === null) continue;
    await cmd('SADD', key('pushs'), id);
    return next;
  }
  throw new Error('push busy');
}

export async function addSub(id, sub) {
  const ok = ownerKey(sub.endpoint);
  const prev = await cmd('GET', ok);
  if (prev && prev !== id) await mutateSubs(String(prev), (l) => l.filter((s) => s.endpoint !== sub.endpoint));
  let dropped = [];
  const next = await mutateSubs(id, (l) => {
    const all = l.filter((s) => s.endpoint !== sub.endpoint).concat({ ...sub, at: Date.now() });
    dropped = all.slice(0, -MAX_SUBS);
    return all.slice(-MAX_SUBS);
  });
  await cmd('SET', ok, id);
  for (const s of dropped) await del(ownerKey(s.endpoint));
  return next;
}

export async function removeSub(id, endpoint) {
  const next = await mutateSubs(id, (l) => l.filter((s) => s.endpoint !== endpoint));
  if ((await cmd('GET', ownerKey(endpoint))) === id) await del(ownerKey(endpoint));
  return next;
}

export async function dropPush(id) {
  const { subs } = await readSubs(id);
  for (const s of subs) if ((await cmd('GET', ownerKey(s.endpoint))) === id) await del(ownerKey(s.endpoint));
  await del(key('push', id));
  await cmd('SREM', key('pushs'), id);
}

export async function pushIds() {
  if (!pushReady()) return [];
  const r = await cmd('SMEMBERS', key('pushs'));
  return Array.isArray(r) ? r.map(String) : [];
}

/* ---------- отправка ---------- */
const hkdf = (salt, ikm, info, len) => Buffer.from(crypto.hkdfSync('sha256', ikm, salt, info, len));

// RFC 8291: одна запись aes128gcm. opt { salt, as } только для проверок.
export function encrypt(sub, payload, opt = {}) {
  const ua = unb64(sub.p256dh), secret = unb64(sub.auth);
  const as = crypto.createECDH('prime256v1');
  if (opt.as) as.setPrivateKey(opt.as); else as.generateKeys();
  const asPub = as.getPublicKey();
  const salt = opt.salt || crypto.randomBytes(16);
  const ikm = hkdf(secret, as.computeSecret(ua), Buffer.concat([Buffer.from('WebPush: info\0'), ua, asPub]), 32);
  const cek = hkdf(salt, ikm, Buffer.from('Content-Encoding: aes128gcm\0'), 16);
  const nonce = hkdf(salt, ikm, Buffer.from('Content-Encoding: nonce\0'), 12);
  const c = crypto.createCipheriv('aes-128-gcm', cek, nonce);
  const body = Buffer.concat([c.update(Buffer.concat([Buffer.from(payload), Buffer.from([2])])), c.final(), c.getAuthTag()]);
  const head = Buffer.alloc(21);
  salt.copy(head, 0);
  head.writeUInt32BE(4096, 16);
  head[20] = asPub.length;
  return Buffer.concat([head, asPub, body]);
}

export function vapidHeader(endpoint, now = Date.now()) {
  const pub = unb64(vapidPub());
  const jwk = { kty: 'EC', crv: 'P-256', d: vapidPriv(), x: b64(pub.subarray(1, 33)), y: b64(pub.subarray(33)) };
  const part = (o) => b64(JSON.stringify(o));
  const data = part({ typ: 'JWT', alg: 'ES256' }) + '.' + part({ aud: new URL(endpoint).origin, exp: Math.floor(now / 1000) + 12 * 3600, sub: process.env.VAPID_SUBJECT || 'mailto:admin@example.com' });
  const sig = crypto.sign('sha256', Buffer.from(data), { key: crypto.createPrivateKey({ key: jwk, format: 'jwk' }), dsaEncoding: 'ieee-p1363' });
  return `vapid t=${data}.${b64(sig)}, k=${vapidPub()}`;
}

// → 'ok' | 'gone' (подписки больше нет) | 'fail'. Адрес подписки в журнал не попадает.
async function sendOne(sub, payload) {
  try {
    const r = await fetchPush(sub.endpoint, {
      method: 'POST',
      redirect: 'error',
      headers: { Authorization: vapidHeader(sub.endpoint), 'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream', TTL: String(TTL), Urgency: 'high' },
      body: encrypt(sub, payload),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (r.status >= 200 && r.status < 300) return 'ok';
    if (r.status === 404 || r.status === 410) return 'gone';
    console.error('push failed', new URL(sub.endpoint).hostname, r.status);
  } catch (e) { console.error('push failed', e && e.name); }
  return 'fail';
}

// Одно напоминание на все устройства аккаунта. Отмершие подписки удаляются и из subs, и из базы. → { ok, fail }
export async function pushAll(id, subs, text) {
  const payload = JSON.stringify({ title: 'Напоминание', body: String(text), url: '/#reminders' });
  const res = await Promise.all(subs.map((s) => sendOne(s, payload)));
  const gone = subs.filter((s, i) => res[i] === 'gone');
  for (const s of gone) {
    subs.splice(subs.indexOf(s), 1);
    try { await removeSub(id, s.endpoint); } catch (e) { console.error('push cleanup failed', e && e.name); }
  }
  return { ok: res.filter((x) => x === 'ok').length, fail: res.filter((x) => x === 'fail').length };
}
