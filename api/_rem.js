// Личные напоминания аккаунта (этап 3b). Ключ Redis rem:<id аккаунта> (с префиксом DB_PREFIX), запись по версии (CAS) через readRec/writeRec.
//   { custom:    [ { id, date:'YYYY-MM-DD', slot:'h07'|'h07m30' … 'h23'|'h23m30' (или старые 'day'|'evening'), text, on, sent:boolean } ],
//     recurring: [ { id, date:'YYYY-MM-DD' (дата отсчёта), every:'day'|'week'|'2weeks'|'month', days?:[числа месяца 1..31, по возрастанию] (тогда every всегда 'month'), slot, text, on, sent:{'YYYY-MM-DD':true} } ] }
// Получатель один: Telegram, привязанный к аккаунту (tg:<id>, см. _acc.js). Постоянных напоминаний и поля «кому» больше нет.
// Состояние бота (псевдонимы, ожидающие запросы) лежит отдельно, не здесь: бот пишет его на каждое сообщение, а эту запись читает и пишет cron.
// Расписание (recDue, recNext), mskNow, лимиты и EVERY живут здесь; _bot.js их не знает.
// Часовые пояса (этап 5, часть 2): «сегодня», слот и час считаются по настенным часам пояса владельца записи (tzOf(acc), _tz.js; нет поля = Москва); у общих напоминаний
// пары — по поясу каждой стороны отдельно (sideTzs). Счёт в индексе dueq остаётся абсолютным моментом (мс UTC).
// Общие напоминания соединённой пары (этап 5, «Соединить аккаунты», часть 4): запись shr:<меньший id>:<больший id>, та же форма списков, но у каждого напоминания
// две галочки и две отметки отправки, по одной на аккаунт: on:{a,b}, sent:{a,b} (временные) и sent:{'YYYY-MM-DD':{a,b}} (повторяющиеся).
// a — аккаунт с меньшим id, b — с большим (sideOf). Читать и писать можно только через readShr/mutateShr, а доступ давать только после partnerAcc (target).
import { readRec, writeRec, isPrecond } from './_lib.js';
import { getLink, getAcc, partnerAcc, pairId } from './_acc.js';
import { dueLower, pairMember } from './_due.js';
import { DEFAULT_TZ, nowIn, zonedToMs, dayEndIn, tzOf } from './_tz.js';

export const CUSTOM_MAX = 50; // не больше 50 временных напоминаний
export const RECURRING_MAX = 30; // не больше 30 повторяющихся
export const EVERY = ['day', 'week', '2weeks', 'month']; // каждый день / каждую неделю / каждые 2 недели / каждый месяц (every:'day' не путать со слотом 'day' = 14:00)

/* ---------- время ---------- */
// → { month, date, hour, minute } по Москве: hour — час (0–23), minute — минута (0–59). Остаётся для кода, которому пояс аккаунта ещё не передан; новый код берёт nowIn(tz) из _tz.js
// (пояс аккаунта — tzOf(acc)). Время берётся через Date.now(), чтобы тесты могли его подменять.
export const mskNow = (d = new Date(Date.now())) => nowIn(DEFAULT_TZ, d);

/* ---------- повторяющиеся: когда срабатывают ---------- */
// С даты отсчёта: каждый день, каждые 7 / 14 дней или раз в месяц в то же число (если числа в месяце нет, например 31-го, то в последний день месяца).
const daysIn = (cm) => { const [y, m] = cm.split('-').map(Number); return new Date(Date.UTC(y, m, 0)).getUTCDate(); };
const iso = (t) => new Date(t).toISOString().slice(0, 10);
const dayNum = (s) => Math.round(Date.parse(s + 'T00:00:00Z') / 864e5);
export function recDue(it, date) {
  if (!it || typeof it.date !== 'string' || typeof date !== 'string' || date < it.date) return false;
  if (it.every === 'day') return true; // date >= it.date уже проверено выше
  if (it.every === 'week') return (dayNum(date) - dayNum(it.date)) % 7 === 0;
  if (it.every === '2weeks') return (dayNum(date) - dayNum(it.date)) % 14 === 0;
  if (it.every === 'month') {
    // days: несколько чисел месяца (одно сообщение в каждое); без days — число даты отсчёта. Числа больше длины месяца переходят на его последний день.
    const dim = daysIn(date.slice(0, 7)), d = +date.slice(8, 10), ds = Array.isArray(it.days) && it.days.length ? it.days : [+it.date.slice(8, 10)];
    return ds.some((x) => d === Math.min(x, dim));
  }
  return false;
}
// Числа месяца для повторяющегося: массив целых 1..31 без повторов по возрастанию или null (пусто, не массив, мусор).
export function cleanDays(v) {
  if (!Array.isArray(v) || v.length < 1 || v.length > 31 || !v.every((x) => Number.isInteger(x) && x >= 1 && x <= 31)) return null;
  return [...new Set(v)].sort((a, b) => a - b);
}
// Дата первого срабатывания для чисел days: не раньше from.
export const firstOfDays = (days, from) => recNext({ date: from, every: 'month', days }, from);
export function recNext(it, from) {
  for (let i = 0; i < 70; i++) { const d = iso(Date.parse(from + 'T00:00:00Z') + i * 864e5); if (recDue(it, d)) return d; }
  return '';
}

// Слоты «после HH:MM» по Москве: сетка с шагом 30 минут, 07:00…23:30. Ключ: 'h' + две цифры часа для HH:00 ('h07') и 'h' + час + 'm30' для HH:30 ('h07m30').
// Старые 'day' (14:00) и 'evening' (18:00) остаются допустимыми и равны h14 и h18: записи не переписываются. Расписание сравнивает слоты по минутам от полуночи
// (SLOT_MIN: planRem, planShr, slotMs, проверка «late»).
export const FIRST_HOUR = 7, LAST_HOUR = 23;
export const SLOT_MIN = (() => {
  const o = { day: 14 * 60, evening: 18 * 60 };
  for (let h = FIRST_HOUR; h <= LAST_HOUR; h++) { const k = 'h' + String(h).padStart(2, '0'); o[k] = h * 60; o[k + 'm30'] = h * 60 + 30; }
  return o;
})();
export const MAX_DAYS = 370; // чуть больше года вперёд (на сайте 365)
export const MAX_TEXT = 300;

// Минуты от московской полуночи по результату mskNow() (для проверки «сегодня этот слот уже наступил»: date и минуты из одного замера).
export const minOf = (now) => now.hour * 60 + now.minute;

export function validDate(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(s + 'T00:00:00Z');
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

export function cleanText(v) {
  if (typeof v !== 'string') return '';
  return v
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .replace(/\r\n?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export const own = (o, k) => typeof k === 'string' && Object.prototype.hasOwnProperty.call(o, k);
export const idOk = (s) => typeof s === 'string' && /^[0-9a-f]{12}$/.test(s);
export const lastDay = (today) => new Date(Date.parse(today + 'T00:00:00Z') + MAX_DAYS * 864e5).toISOString().slice(0, 10);
export const addDays = (date, n) => new Date(Date.parse(date + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);

/* ---------- запись аккаунта: чтение, нормализация, изменение ---------- */
// Из Redis берём только допустимые записи с допустимыми полями: чужое и испорченное отбрасывается при первой же записи.
function custom1(it) {
  if (!it || !idOk(it.id) || !validDate(it.date) || !own(SLOT_MIN, it.slot) || typeof it.text !== 'string' || !it.text) return null;
  return { id: it.id, date: it.date, slot: it.slot, text: it.text.slice(0, MAX_TEXT), on: it.on !== false, sent: it.sent === true };
}
function rec1(it) {
  if (!it || !idOk(it.id) || !validDate(it.date) || !own(SLOT_MIN, it.slot) || !EVERY.includes(it.every) || typeof it.text !== 'string' || !it.text) return null;
  const sent = {};
  if (it.sent && typeof it.sent === 'object' && !Array.isArray(it.sent)) for (const d of Object.keys(it.sent)) if (validDate(d) && it.sent[d]) sent[d] = true;
  const days = cleanDays(it.days), out = { id: it.id, date: it.date, every: days ? 'month' : it.every, slot: it.slot, text: it.text.slice(0, MAX_TEXT), on: it.on !== false, sent };
  if (days) out.days = days;
  return out;
}
export const normRem = (raw) => ({
  custom: (Array.isArray(raw && raw.custom) ? raw.custom : []).map(custom1).filter(Boolean).slice(0, CUSTOM_MAX),
  recurring: (Array.isArray(raw && raw.recurring) ? raw.recurring : []).map(rec1).filter(Boolean).slice(0, RECURRING_MAX),
});

// → { rem, etag } (нет записи: пустые списки и etag null)
export async function readRem(id) {
  const { raw, etag } = await readRec('rem', id);
  return { rem: normRem(raw), etag };
}

// Читает запись, применяет fn(rem) и пишет по версии. Чужая запись между чтением и записью: повтор со свежими данными (до 6 раз).
// fn меняет rem и возвращает undefined либо { err }; при err ничего не пишется (fn не должна менять rem до проверки).
// После записи индекс dueq понижается до ближайшей отправки (dueTouch); opt.due === false — не трогать индекс (cron уточняет его сам).
// opt.tz — пояс аккаунта, если вызывающий его уже знает (target); иначе для индекса читается acc:<id> (+1 команда).
// → { rem } или { rem, err }
export async function mutateRem(id, fn, opt) {
  for (let attempt = 0; attempt < 6; attempt++) {
    const { rem, etag } = await readRem(id);
    const before = JSON.stringify(rem);
    const r = fn(rem);
    if (r && r.err) return { rem, err: r.err };
    if (JSON.stringify(rem) === before) return { rem };
    try { await writeRec('rem', id, rem, etag); }
    catch (e) { if (!isPrecond(e)) throw e; continue; }
    if (!opt || opt.due !== false) {
      const tz = opt && opt.tz ? opt.tz : tzOf(await getAcc(id));
      await dueTouch(id, nextDueRem(rem, nowIn(tz), tz));
    }
    return { rem };
  }
  throw new Error('rem busy');
}

/* ---------- вид для сайта ---------- */
const slotKey = (it) => String(SLOT_MIN[it.slot]).padStart(4, '0'); // для сортировки: минуты слота от полуночи
const cmp = (x, y) => (x < y ? -1 : x > y ? 1 : 0);

export const publicCustom = (rem) => rem.custom
  .map((it) => ({ id: it.id, date: it.date, slot: it.slot, text: it.text, on: it.on, sent: it.sent }))
  .sort((a, b) => cmp(a.date + slotKey(a), b.date + slotKey(b)));

// next — ближайшая дата срабатывания (если сегодняшнее уже ушло, то следующая); «сегодня» по поясу tz смотрящего (по умолчанию Москва)
export function publicRecurring(rem, tz = DEFAULT_TZ) {
  const today = nowIn(tz).date, tomorrow = addDays(today, 1);
  return rem.recurring
    .map((it) => ({ id: it.id, date: it.date, every: it.every, ...(it.days ? { days: it.days } : {}), slot: it.slot, text: it.text, on: it.on, next: recNext(it, recDue(it, today) && it.sent[today] ? tomorrow : today) }))
    .sort((a, b) => cmp((a.next || '9') + slotKey(a), (b.next || '9') + slotKey(b)));
}

// Ответ всех эндпоинтов напоминаний: { linked, username?, custom, recurring, shared? }. linked — привязан ли Telegram к аккаунту;
// username (без @, может быть пустым) есть только у привязанного и берётся из той же записи tg:<id>, что и linked (одна команда Redis):
// блок «Telegram» на сайте показывает @имя из этого ответа и не делает отдельный GET /api/tglink.
// shared есть только у соединённого аккаунта (нет поля = не соединён): { linked:true, name, custom, recurring }, у каждого напоминания on — своя галочка,
// pon — галочка партнёра. ctx — { tz, pr, shr }: tz — пояс аккаунта, pr и shr — если вызывающий уже проверил пару и прочитал общую запись (иначе читается здесь).
// Пояс аккаунта без ctx.tz читается из acc:<id> (+1 команда); «сегодня» для общих берётся по поясу смотрящего.
export async function pubRem(id, rem, ctx) {
  const c = ctx || {};
  const [l, pr, tz] = await Promise.all([getLink(id), 'pr' in c ? c.pr : partnerAcc(id), c.tz ? c.tz : getAcc(id).then(tzOf)]);
  const out = { linked: !!l, ...(l ? { username: l.un || '' } : {}), custom: publicCustom(rem), recurring: publicRecurring(rem, tz) };
  if (pr) {
    const shr = c.shr ? c.shr : (await readShr(id, pr.id)).shr;
    out.shared = pubShr(sideOf(id, pr.id), pr.acc.name || '', shr, tz);
  }
  return out;
}

/* ---------- индекс dueq: когда ближайшая отправка ---------- */
// Время слота в мс (UTC) по настенным часам пояса tz (по умолчанию Москва, UTC+3 без летнего времени). Конец суток этого пояса: dayEndMs.
export const slotMs = (date, slot, tz = DEFAULT_TZ) => zonedToMs(date, SLOT_MIN[slot], tz);
export const dayEndMs = (date, tz = DEFAULT_TZ) => dayEndIn(date, tz);
// Ближайшая дата повторяющегося, которой ещё нет в отметках: не раньше сегодня и не раньше даты отсчёта; sentToday — сегодняшнее уже ушло.
function recNextDate(it, today, sentToday) {
  const d = recNext(it, it.date > today ? it.date : today);
  return d === today && sentToday ? recNext(it, addDays(today, 1)) : d;
}
// Ближайшее время отправки личных напоминаний (мс) или null. Вчерашнее неотправленное не считается: cron его не догоняет. Прошедший час сегодня считается (догонка).
// now — настенное время аккаунта (nowIn(tz)), tz — его пояс (по умолчанию Москва).
export function nextDueRem(rem, now, tz = DEFAULT_TZ) {
  let best = null;
  const upd = (ms) => { if (best === null || ms < best) best = ms; };
  for (const it of rem.custom) if (it.on !== false && !it.sent && it.date >= now.date) upd(slotMs(it.date, it.slot, tz));
  for (const it of rem.recurring) {
    if (it.on === false) continue;
    const d = recNextDate(it, now.date, !!it.sent[now.date]);
    if (d) upd(slotMs(d, it.slot, tz));
  }
  return best;
}
// То же для общих напоминаний пары: учитываются только стороны из sides ('a', 'b'). tzs — { a, b } пояса сторон: тогда «сегодня» и слот каждой стороны считаются
// по её поясу (now игнорируется, время берётся из Date.now()), а счёт — ближайшее из моментов сторон. Без tzs обе стороны по Москве и по переданному now.
export function nextDueShr(shr, now, sides, tzs) {
  let best = null;
  const upd = (ms) => { if (best === null || ms < best) best = ms; };
  for (const s of sides) {
    const tz = tzs ? tzs[s] : DEFAULT_TZ, n = tzs ? nowIn(tz) : now;
    for (const it of shr.custom) if (it.date >= n.date && it.on[s] && !it.sent[s]) upd(slotMs(it.date, it.slot, tz));
    for (const it of shr.recurring) {
      if (!it.on[s]) continue;
      const d = recNextDate(it, n.date, !!(it.sent[n.date] && it.sent[n.date][s]));
      if (d) upd(slotMs(d, it.slot, tz));
    }
  }
  return best;
}
// Понизить счёт члена индекса. Сбой индекса не отменяет уже записанные данные: суточная перестройка его исправит.
async function dueTouch(member, ms) {
  if (ms === null) return;
  try { await dueLower(member, ms); } catch (e) { console.error('dueq failed', e && (e.kind || e.name), e && e.message); }
}

/* ---------- расписание ---------- */
// Пора ли слать: slot задан (ручной запуск /api/cron?slot=…) — только слот ровно этого времени (h15 не берёт h15m30), время суток не смотрим; slot не задан и в now есть hour —
// всё, чьё время уже наступило (минуты берутся из now.minute, нет — 0; догоняем в тот же день, пометка «отправлено» не даёт дубля); нет ни того ни другого (сухой прогон с date) — весь день.
const slotDue = (it, now, slot) => (slot ? SLOT_MIN[it.slot] === SLOT_MIN[slot] : typeof now.hour !== 'number' || SLOT_MIN[it.slot] <= now.hour * 60 + (now.minute || 0));

// Что отправить сегодня: см. slotDue. Меняет rem: помечает отправки заранее, чтобы повторный запуск cron не дублировал.
// → [{ kind:'custom'|'rec', cid, text, date }]. Вызывать внутри mutateRem и только для аккаунтов с привязанным Telegram.
export function planRem(rem, now, slot) {
  const out = [];
  for (const it of rem.custom) {
    if (it.on === false || it.sent || it.date !== now.date) continue;
    if (!slotDue(it, now, slot)) continue;
    it.sent = true;
    out.push({ kind: 'custom', cid: it.id, text: it.text, date: now.date });
  }
  for (const it of rem.recurring) {
    if (it.on === false || it.sent[now.date] || !recDue(it, now.date)) continue;
    if (!slotDue(it, now, slot)) continue;
    it.sent[now.date] = true;
    out.push({ kind: 'rec', cid: it.id, text: it.text, date: now.date });
  }
  // Чтобы записи не росли: временные старше 60 дней и отметки повторяющихся старше 60 дней удаляются.
  const old = addDays(now.date, -60);
  rem.custom = rem.custom.filter((it) => it.date >= old);
  for (const it of rem.recurring) for (const d of Object.keys(it.sent)) if (d < old) delete it.sent[d];
  return out;
}

// Снимает отметку «отправлено» у неудавшихся отправок (элементы planRem): ручной повтор /api/cron отправит их снова.
export function unclaimRem(rem, fails) {
  for (const f of fails) {
    if (f.kind === 'rec') { const it = rem.recurring.find((x) => x.id === f.cid); if (it) delete it.sent[f.date]; }
    else { const it = rem.custom.find((x) => x.id === f.cid); if (it) it.sent = false; }
  }
}

/* ---------- общие напоминания пары ---------- */
export const sideOf = (id, pid) => (id < pid ? 'a' : 'b'); // a — аккаунт с меньшим id
export const other = (side) => (side === 'a' ? 'b' : 'a');
// Пояса сторон пары { a, b } по поясам аккаунта id и его партнёра pid (нужны nextDueShr и cron).
export const sideTzs = (id, pid, tzId, tzPid) => (id < pid ? { a: tzId, b: tzPid } : { a: tzPid, b: tzId });
const two = (v, pick) => ({ a: pick(v && v.a), b: pick(v && v.b) });
const flag = (x) => x !== false; // галочка: нет значения = включено
const done = (x) => x === true; // отправлено: только явное true

function scustom1(it) {
  if (!it || !idOk(it.id) || !validDate(it.date) || !own(SLOT_MIN, it.slot) || typeof it.text !== 'string' || !it.text) return null;
  return { id: it.id, date: it.date, slot: it.slot, text: it.text.slice(0, MAX_TEXT), on: two(it.on, flag), sent: two(it.sent, done) };
}
function srec1(it) {
  if (!it || !idOk(it.id) || !validDate(it.date) || !own(SLOT_MIN, it.slot) || !EVERY.includes(it.every) || typeof it.text !== 'string' || !it.text) return null;
  const sent = {};
  if (it.sent && typeof it.sent === 'object' && !Array.isArray(it.sent)) {
    for (const d of Object.keys(it.sent)) {
      if (!validDate(d)) continue;
      const v = two(it.sent[d], done);
      if (v.a || v.b) sent[d] = v;
    }
  }
  const days = cleanDays(it.days), out = { id: it.id, date: it.date, every: days ? 'month' : it.every, slot: it.slot, text: it.text.slice(0, MAX_TEXT), on: two(it.on, flag), sent };
  if (days) out.days = days;
  return out;
}
// Новое поле общих напоминаний сначала добавить сюда (scustom1/srec1/normShr), иначе оно потеряется при первой же записи.
export const normShr = (raw) => ({
  custom: (Array.isArray(raw && raw.custom) ? raw.custom : []).map(scustom1).filter(Boolean).slice(0, CUSTOM_MAX),
  recurring: (Array.isArray(raw && raw.recurring) ? raw.recurring : []).map(srec1).filter(Boolean).slice(0, RECURRING_MAX),
});

// Новые общие напоминания: обе галочки включены (партнёр может выключить свою)
export const newShrCustom = (it) => ({ ...it, on: { a: true, b: true }, sent: { a: false, b: false } });
export const newShrRec = (it) => ({ ...it, on: { a: true, b: true }, sent: {} });
export const anySent = (it) => !!(it.sent && (it.sent.a || it.sent.b)); // временное общее: отправлено хотя бы одному

// → { shr, etag } (нет записи: пустые списки и etag null). a и b — id пары в любом порядке.
export async function readShr(a, b) {
  const { raw, etag } = await readRec('shr', pairId(a, b));
  return { shr: normShr(raw), etag };
}

// Как mutateRem, но для общей записи пары. fn(shr, me, other): me и other — 'a'/'b' (свой и партнёра для id). Вызывать только после partnerAcc(id).
// Индекс: член p:<id>:<id> пары, счёт — ближайшая отправка любой из двух сторон (у какой стороны привязан Telegram, решает cron).
// opt.tzs — { a, b } пояса сторон (sideTzs), если вызывающий их уже знает (target); иначе для индекса читаются оба acc (+2 команды).
export async function mutateShr(id, pid, fn, opt) {
  const me = sideOf(id, pid);
  for (let attempt = 0; attempt < 6; attempt++) {
    const { shr, etag } = await readShr(id, pid);
    const before = JSON.stringify(shr);
    const r = fn(shr, me, other(me));
    if (r && r.err) return { shr, err: r.err };
    if (JSON.stringify(shr) === before) return { shr };
    try { await writeRec('shr', pairId(id, pid), shr, etag); }
    catch (e) { if (!isPrecond(e)) throw e; continue; }
    if (!opt || opt.due !== false) {
      const tzs = opt && opt.tzs ? opt.tzs : sideTzs(id, pid, tzOf(await getAcc(id)), tzOf(await getAcc(pid)));
      await dueTouch(pairMember(id, pid), nextDueShr(shr, null, ['a', 'b'], tzs));
    }
    return { shr };
  }
  throw new Error('shr busy');
}

// Вид для сайта: me — сторона аккаунта ('a'/'b'). on/sent — свои, pon/psent — партнёра. «Сегодня» — по поясу tz смотрящего.
function pubShr(me, name, shr, tz = DEFAULT_TZ) {
  const you = other(me), today = nowIn(tz).date, tomorrow = addDays(today, 1);
  return {
    linked: true,
    name,
    custom: shr.custom
      .map((it) => ({ id: it.id, date: it.date, slot: it.slot, text: it.text, on: it.on[me], pon: it.on[you], sent: it.sent[me], psent: it.sent[you] }))
      .sort((x, y) => cmp(x.date + slotKey(x), y.date + slotKey(y))),
    recurring: shr.recurring
      .map((it) => {
        const mine = recDue(it, today) && !!(it.sent[today] && it.sent[today][me]);
        return { id: it.id, date: it.date, every: it.every, ...(it.days ? { days: it.days } : {}), slot: it.slot, text: it.text, on: it.on[me], pon: it.on[you], next: recNext(it, mine ? tomorrow : today) };
      })
      .sort((x, y) => cmp((x.next || '9') + slotKey(x), (y.next || '9') + slotKey(y))),
  };
}

// Расписание общих для одной стороны (side): то же, что planRem, но галочка и отметка отправки берутся по стороне.
// Вызывать внутри mutateShr и только для аккаунтов с привязанным Telegram. → [{ kind:'custom'|'rec', cid, text, date }]
export function planShr(shr, now, slot, side) {
  const out = [];
  for (const it of shr.custom) {
    if (!it.on[side] || it.sent[side] || it.date !== now.date) continue;
    if (!slotDue(it, now, slot)) continue;
    it.sent[side] = true;
    out.push({ kind: 'custom', cid: it.id, text: it.text, date: now.date, shared: true });
  }
  for (const it of shr.recurring) {
    if (!it.on[side] || (it.sent[now.date] && it.sent[now.date][side]) || !recDue(it, now.date)) continue;
    if (!slotDue(it, now, slot)) continue;
    it.sent[now.date] = { ...(it.sent[now.date] || { a: false, b: false }), [side]: true };
    out.push({ kind: 'rec', cid: it.id, text: it.text, date: now.date, shared: true });
  }
  const old = addDays(now.date, -60);
  shr.custom = shr.custom.filter((it) => it.date >= old);
  for (const it of shr.recurring) for (const d of Object.keys(it.sent)) if (d < old) delete it.sent[d];
  return out;
}

// Снимает отметку стороны у неудавшихся отправок (элементы planShr).
export function unclaimShr(shr, fails, side) {
  for (const f of fails) {
    if (f.kind === 'rec') {
      const it = shr.recurring.find((x) => x.id === f.cid);
      if (it && it.sent[f.date]) { it.sent[f.date][side] = false; if (!it.sent[f.date].a && !it.sent[f.date].b) delete it.sent[f.date]; }
    } else { const it = shr.custom.find((x) => x.id === f.cid); if (it) it.sent[side] = false; }
  }
}

// Куда писать обработчикам /api/custom и /api/recurring: shared=false — личная запись аккаунта, true — общая запись пары (нужна связь).
// → null (shared, но пары нет) | { sh, tz, nows(), mut(fn), out(r) }. mut(fn) для общей вызывает fn(shr, me, other), для личной fn(rem).
// out(r) — тело ответа: то же, что GET /api/reminders. tz — пояс аккаунта; nows() — настенное время тех, кого касается запись: у личной один аккаунт (первый элемент — свой),
// у общей оба (свой, партнёра). Пояс читается один раз здесь (+1 команда acc:<id>) и дальше передаётся в mut и out.
export async function target(uid, shared) {
  const acc = await getAcc(uid);
  if (!acc) return { gone: true }; // аккаунт удалён, а cookie ещё жива: вызывающий отвечает 401
  const tz = tzOf(acc);
  if (!shared) return { sh: false, tz, nows: () => [nowIn(tz)], mut: (fn) => mutateRem(uid, (s) => fn(s), { tz }), out: (r) => pubRem(uid, r.rem, { tz }) };
  const pr = await partnerAcc(uid);
  if (!pr) return null;
  const ptz = tzOf(pr.acc), tzs = sideTzs(uid, pr.id, tz, ptz);
  return {
    sh: true,
    tz,
    nows: () => [nowIn(tz), nowIn(ptz)],
    mut: (fn) => mutateShr(uid, pr.id, fn, { tzs }),
    out: async (r) => pubRem(uid, (await readRem(uid)).rem, { tz, pr, shr: r.shr }),
  };
}

// Проверка даты и слота нового или перенесённого напоминания относительно настенного времени каждого из nows (у общего — обеих сторон: иначе оно могло бы
// оказаться уже прошедшим у партнёра и не дойти до него). → 'bad date' (дата прошла) | 'late' (сегодня слот уже наступил) | null.
export function whenErr(nows, date, slot) {
  for (const n of nows) {
    if (date < n.date) return 'bad date';
    if (date === n.date && minOf(n) >= SLOT_MIN[slot]) return 'late';
  }
  return null;
}
