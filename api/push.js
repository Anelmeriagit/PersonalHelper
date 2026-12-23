// Пуши на устройства аккаунта (одна функция на все действия: лимит 12 функций на Hobby, это двенадцатая).
//   GET    → { key, endpoints }: публичный ключ VAPID ('' = пуши не настроены) и адреса подписанных устройств этого аккаунта
//   POST   { subscription } → то же: подписать устройство; { test: true } → { ok, fail }: проверочное уведомление
//   DELETE { endpoint } → то же: отписать устройство
import { session, liveAcc } from './_lib.js';
import { dbReady, key, hit } from './_db.js';
import { pushReady, publicKey, cleanSub, readSubs, addSub, removeSub, pushAll } from './_push.js';
import { reindexAccount } from './_reindex.js';

const WIN = 10 * 60 * 1000, MAX = 20; // не больше 20 подписок и проверок на аккаунт за 10 минут

const view = (subs) => ({ key: publicKey(), endpoints: subs.map((s) => s.endpoint) });

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  const user = session(req);
  if (!user) return res.status(401).json({ error: 'auth' });
  if (!['GET', 'POST', 'DELETE'].includes(req.method)) return res.status(405).end();
  if (!dbReady()) return res.status(503).json({ error: 'Сервер не настроен' });
  if (!pushReady()) return req.method === 'GET' ? res.status(200).json(view([])) : res.status(503).json({ error: 'Уведомления не настроены' });
  try {
    if (!(await liveAcc(req, res))) return;
    if (req.method === 'GET') return res.status(200).json(view((await readSubs(user)).subs));
    if (!String(req.headers['content-type'] || '').startsWith('application/json')) return res.status(415).json({ error: 'json' });
    const body = req.body || {};
    if (req.method === 'DELETE') {
      if (typeof body.endpoint !== 'string') return res.status(400).json({ error: 'bad request' });
      return res.status(200).json(view(await removeSub(user, body.endpoint)));
    }
    const sub = body.test ? null : cleanSub(body.subscription);
    if (!body.test && !sub) return res.status(400).json({ error: 'bad request' });
    if (await hit(key('rl', 'push', user), WIN) > MAX) return res.status(429).json({ error: 'Слишком часто. Подождите несколько минут.' });
    if (body.test) return res.status(200).json(await pushAll(user, (await readSubs(user)).subs, 'Проверка: уведомления работают.'));
    const subs = await addSub(user, sub);
    try { await reindexAccount(user); } catch (e) { console.error('push reindex', e && e.name); } // напоминания могли ждать, пока не было ни одного канала
    return res.status(200).json(view(subs));
  } catch (e) {
    console.error('push', e && e.name, e && e.message);
    return res.status(503).json({ error: 'Сервис временно недоступен. Попробуйте позже.' });
  }
}
