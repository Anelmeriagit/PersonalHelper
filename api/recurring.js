import crypto from 'node:crypto';
import { session, signedOut } from './_lib.js';
import { EVERY, RECURRING_MAX, SLOT_MIN, MAX_TEXT, minOf, validDate, cleanText, own, idOk, lastDay, target, whenErr, newShrRec, cleanDays, firstOfDays, addDays } from './_rem.js';

// Повторяющиеся напоминания аккаунта из сессии. Данные: rem:<id> (см. _rem.js).
//   POST   /api/recurring   {date:'YYYY-MM-DD', every:'day'|'week'|'2weeks'|'month', slot:'h07'|'h07m30' … 'h23'|'h23m30' (или 'day'|'evening'), text, shared?:true}
//                           или {days:[3,7,15,20], slot, text, shared?:true}: несколько чисел месяца, каждый месяц, одно сообщение в каждое число;
//                           date и every тогда не нужны (сервер ставит every:'month' и дату первого срабатывания: сегодня, если время слота не прошло, иначе ближайшее число)
//   PUT    /api/recurring   {id, key:'on', value:boolean, shared?:true, who?:'me'|'partner'}   — включить / выключить
//   PUT    /api/recurring   {id, text?, date?, slot?, every?, days?, shared?:true}             — правка (date — новая дата отсчёта; days — новые числа месяца, дата пересчитывается;
//                           date или every без days возвращают обычное расписание и убирают days)
//   DELETE /api/recurring?id=<id>[&shared=1]
// shared, who и 409 {error:'nopair'}: как у /api/custom (общее напоминание соединённой пары, у каждого аккаунта своя галочка).
// Каждый ответ — то же, что GET /api/reminders ({linked, custom, recurring, shared?}).
// Отправку делает api/cron.js (слоты с шагом 30 минут по настенным часам пояса аккаунта, у общего — каждой стороны по её поясу), расписание считает recDue() в _rem.js.
// «Сегодня» и «время слота уже прошло» считаются по поясу автора (дата первого срабатывания по days — тоже); у общего напоминания дата и слот проверяются по поясу каждой стороны.

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  const uid = session(req);
  if (!uid) return res.status(401).json({ error: 'auth' });
  try {
    if (req.method === 'DELETE') {
      const id = String((req.query && req.query.id) || '');
      if (!idOk(id)) return res.status(400).json({ error: 'bad request' });
      const T = await target(uid, !!req.query && req.query.shared === '1');
      if (!T) return res.status(409).json({ error: 'nopair' });
      if (T.gone) return signedOut(res);
      const r = await T.mut((s) => { s.recurring = s.recurring.filter((it) => it.id !== id); });
      return res.status(200).json(await T.out(r));
    }

    if (req.method !== 'POST' && req.method !== 'PUT') return res.status(405).end();
    if (!String(req.headers['content-type'] || '').includes('application/json')) return res.status(415).end();
    let b = req.body;
    try { if (typeof b === 'string') b = JSON.parse(b); } catch { return res.status(400).json({ error: 'bad request' }); }
    b = b && typeof b === 'object' ? b : {};
    const T = await target(uid, b.shared === true);
    if (!T) return res.status(409).json({ error: 'nopair' });
    if (T.gone) return signedOut(res);
    const out = async (r) => res.status(200).json(await T.out(r));

    if (req.method === 'POST') {
      const { slot } = b;
      let { date, every } = b;
      const text = cleanText(b.text), days = own(b, 'days') ? cleanDays(b.days) : undefined;
      if (days === null || !own(SLOT_MIN, slot) || !text || text.length > MAX_TEXT) return res.status(400).json({ error: 'bad request' });
      const nows = T.nows(), now = nows[0];
      if (days) {
        every = 'month';
        date = firstOfDays(days, minOf(now) >= SLOT_MIN[slot] ? addDays(now.date, 1) : now.date);
        if (!date) return res.status(400).json({ error: 'bad request' });
      } else {
        if (!validDate(date) || !EVERY.includes(every)) return res.status(400).json({ error: 'bad request' });
        if (date > lastDay(now.date)) return res.status(400).json({ error: 'bad date' });
        const we = whenErr(nows, date, slot);
        if (we) return res.status(400).json({ error: we });
      }
      const r = await T.mut((s) => {
        if (s.recurring.length >= RECURRING_MAX) return { err: 'limit' };
        const it = { id: crypto.randomBytes(6).toString('hex'), date, every, slot, text, on: true, sent: {} };
        if (days) it.days = days;
        s.recurring.push(T.sh ? newShrRec(it) : it);
      });
      if (r.err) return res.status(409).json({ error: r.err });
      return out(r);
    }

    const { id } = b;
    if (!idOk(id)) return res.status(400).json({ error: 'bad request' });
    let r;

    if (!own(b, 'key')) {
      // PUT: правка текста, времени, частоты и/или даты отсчёта. Отметки «отправлено» хранятся по датам, поэтому
      // сегодняшнюю отправку после правки повторно не пришлют.
      const hasText = own(b, 'text'), hasDate = own(b, 'date'), hasSlot = own(b, 'slot'), hasEvery = own(b, 'every'), hasDays = own(b, 'days');
      if (!hasText && !hasDate && !hasSlot && !hasEvery && !hasDays) return res.status(400).json({ error: 'bad request' });
      const days = hasDays ? cleanDays(b.days) : null;
      if (hasDays && !days) return res.status(400).json({ error: 'bad request' });
      const text = hasText ? cleanText(b.text) : '';
      if (hasText && (!text || text.length > MAX_TEXT)) return res.status(400).json({ error: 'bad request' });
      if (hasDate && !hasDays && !validDate(b.date)) return res.status(400).json({ error: 'bad request' });
      if (hasSlot && !own(SLOT_MIN, b.slot)) return res.status(400).json({ error: 'bad request' });
      if (hasEvery && !hasDays && !EVERY.includes(b.every)) return res.status(400).json({ error: 'bad request' });
      const nows = T.nows(), now = nows[0];
      if (hasDate && !hasDays && (b.date > lastDay(now.date) || nows.some((n) => b.date < n.date))) return res.status(400).json({ error: 'bad date' });
      r = await T.mut((s) => {
        const it = s.recurring.find((x) => x.id === id);
        if (!it) return { err: 'gone' };
        if (hasSlot) it.slot = b.slot;
        if (hasDays) {
          it.days = days;
          it.every = 'month';
          it.date = firstOfDays(days, minOf(now) >= SLOT_MIN[it.slot] ? addDays(now.date, 1) : now.date) || it.date;
        } else {
          if (hasDate) it.date = b.date;
          if (hasEvery) it.every = b.every;
          if (hasDate || hasEvery) delete it.days;
        }
        if (hasText) it.text = text;
      });
    } else {
      // PUT: включить/выключить
      const { key, value } = b;
      if (key !== 'on' || typeof value !== 'boolean') return res.status(400).json({ error: 'bad request' });
      if (own(b, 'who') && b.who !== 'me' && b.who !== 'partner') return res.status(400).json({ error: 'bad request' });
      r = await T.mut((s, me, they) => {
        const it = s.recurring.find((x) => x.id === id);
        if (!it) return { err: 'gone' };
        if (T.sh) it.on[b.who === 'partner' ? they : me] = value; else it.on = value;
      });
    }
    if (r.err === 'gone') return res.status(404).json({ error: 'gone' });
    if (r.err) return res.status(400).json({ error: r.err });
    return out(r);
  } catch (e) {
    console.error('recurring', e && e.name, e && e.message);
    return res.status(500).json({ error: 'storage' });
  }
}
