import { session, liveAcc } from './_lib.js';
import { readRem, pubRem } from './_rem.js';
import { tzOf } from './_tz.js';

// GET /api/reminders → { linked, custom, recurring } личных напоминаний аккаунта из сессии. Изменения идут через /api/custom и /api/recurring.
export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  const id = session(req);
  if (!id) return res.status(401).json({ error: 'auth' });
  if (req.method !== 'GET') return res.status(405).end();
  try {
    const acc = await liveAcc(req, res);
    if (!acc) return;
    const { rem } = await readRem(id);
    return res.status(200).json(await pubRem(id, rem, { tz: tzOf(acc) }));
  } catch (e) {
    console.error('reminders', e && e.name, e && e.message);
    return res.status(500).json({ error: 'storage' });
  }
}
