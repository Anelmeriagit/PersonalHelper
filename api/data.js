import { session, renewCookie, loadDoc, writeDoc, clean, gone, isPrecond, PART_RE, monthWindow } from './_lib.js';
import { getAcc, partnerAcc } from './_acc.js';
import { tzOf } from './_tz.js';

const pub = (doc) => ({ months: doc.months, custom: doc.custom });

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  const user = session(req);
  if (!user) return res.status(401).json({ error: 'auth' });
  try {
    if (req.method === 'GET') {
      const acc = await getAcc(user);
      if (!acc) return res.status(401).json({ error: 'auth' });
      const rc = renewCookie(req);
      if (rc) res.setHeader('Set-Cookie', rc);
      const [{ doc }, pr] = await Promise.all([loadDoc(user), partnerAcc(user)]);
      // Кэшбэк партнёра только на просмотр: id берётся только из partnerAcc (полная пара), читается один раз loadDoc, обратно ничего не пишется
      // (PUT ниже всегда пишет документ user). Отдаём имя и месяцы; id, версии и свои категории партнёра сайту не нужны.
      const partner = pr ? { linked: true, name: pr.acc.name || '', data: { months: (await loadDoc(pr.id)).doc.months } } : { linked: false };
      // tz/tzSet — пояс аккаунта (часть 4): сайт узнаёт его при входе без лишних запросов (запись аккаунта уже прочитана выше)
      return res.status(200).json({ id: user, name: acc.name || '', data: pub(doc), rev: doc.rev, partner, tz: tzOf(acc), tzSet: !!acc.tz });
    }
    if (req.method === 'PUT') {
      if (!String(req.headers['content-type'] || '').includes('application/json')) return res.status(415).end();
      if (await gone(res, user)) return;
      let body = req.body;
      if (typeof body === 'string') body = JSON.parse(body);
      const parts = body && typeof body.parts === 'object' && body.parts ? body.parts : {};
      const names = Object.keys(parts);
      const { lo, hi } = monthWindow(); // окно с запасом на все часовые пояса (±14 часов), а не по поясу аккаунта: пояс клиента мог только что смениться
      // Новые месяцы создаём только в окне «прошлый … +2» (по любому поясу); уже существующие (история) менять можно всегда:
      // это нужно, чтобы переименование/удаление своей категории сохранялось по всей истории.
      const inWindow = (k) => k === 'custom' || (k >= lo && k <= hi);
      if (!names.length || names.length > 130 ||
          names.some((k) => !PART_RE.test(k) || !parts[k] || !Number.isInteger(parts[k].base) || !Array.isArray(parts[k].value))) {
        return res.status(400).json({ error: 'bad request' });
      }
      for (let attempt = 0; attempt < 4; attempt++) {
        const { doc, etag } = await loadDoc(user);
        if (names.some((k) => !inWindow(k) && !doc.months[k])) return res.status(400).json({ error: 'bad request' });
        // Версия части изменилась с момента загрузки на устройстве -> конфликт, ничего не пишем.
        const bad = names.filter((k) => parts[k].base !== (doc.rev[k] || 0));
        if (bad.length) return res.status(409).json({ error: 'conflict', parts: bad, data: pub(doc), rev: doc.rev });
        const merged = { months: JSON.parse(JSON.stringify(doc.months)), custom: doc.custom };
        for (const k of names) {
          if (k === 'custom') merged.custom = parts[k].value;
          else merged.months[k] = parts[k].value;
        }
        const next = { ...clean(merged), rev: { ...doc.rev } };
        names.forEach((k) => { next.rev[k] = (doc.rev[k] || 0) + 1; });
        try {
          // Запись проходит, только если версия в Redis не менялась с чтения; иначе перечитываем и повторяем.
          await writeDoc(user, next, etag);
          return res.status(200).json({ ok: true, rev: next.rev });
        } catch (e) {
          if (!isPrecond(e)) throw e;
        }
      }
      return res.status(409).json({ error: 'busy' });
    }
    return res.status(405).end();
  } catch (e) {
    console.error('data', e && e.name, e && e.message);
    return res.status(500).json({ error: 'storage' });
  }
}
