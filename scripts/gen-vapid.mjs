// Разовое создание пары ключей VAPID для пушей: node scripts/gen-vapid.mjs
// Печатает в консоль и ничего не сохраняет. Значения — только в переменные Vercel, в репозиторий не класть.
import crypto from 'node:crypto';

const ec = crypto.createECDH('prime256v1');
ec.generateKeys();
const d = Buffer.concat([Buffer.alloc(32), ec.getPrivateKey()]).subarray(-32);
console.log('VAPID_PUBLIC_KEY=' + ec.getPublicKey().toString('base64url'));
console.log('VAPID_PRIVATE_KEY=' + d.toString('base64url'));
