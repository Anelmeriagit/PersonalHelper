/* Точка входа: каркас страницы (гость и аккаунт, выход, переключение разделов, события вкладки).
   Каждый раздел живёт в своём модуле: cashback/, reminders/, wifi.js, agent/. */
import {$,ls,lset,ldel,nrm} from './util.js';
import {S,api,net,onAuthFail,fresh} from './api.js';
import {dlgConfirm,dlgAlert} from './dialogs.js';
import {hasUnsaved,initCashback,setStatus,stopSave,onVisible as cbVisible,onPage as cbPage,onHidden as cbHidden,discardAll,startSession,finishBoot,toGuest,cbSnapshot,cbNote,pairChanged,nameChanged,cbTz} from './cashback/index.js';
import {initReminders,remLoad,remPair,remWarnSync} from './reminders/index.js';
import {initPush,pushClear,pushForget} from './push.js';
import {initWifi,wifiLoad,wifiClear,wifiForget,wifiSnapshot,wifiChoose} from './wifi.js';
import {initAgent,agClear,agLeave,agVisible,agOnPage,agSnapshot,agPending,agTz} from './agent/index.js';
import {initTheme} from './theme-switch.js';
import {initTg,tgVisible,tgClear} from './tglink.js';
import {initWelcome} from './welcome.js';
import {initAccount,accShow,accSetName} from './account.js';
import {guestSetAg,guestSetWf,guestTzSync,guestClear} from './local.js';
import {DEFAULT_TZ,deviceTz,sameTz} from './tz.js';
import {useTz,curTz} from './time.js';
import {tzShort} from './tzlist.js';
import {initTzHint,tzHintCheck} from './tzhint.js';
import {mergeGuest} from './merge.js';

var editBtn=$('editBtn'),loginRoot=$('loginRoot'),mainNav=$('mainNav');

/* ---------- страницы ---------- */
var PAGES={main:{stage:$('stage'),nav:$('navMain')},rem:{stage:$('remStage'),nav:$('navRem')},wifi:{stage:$('wifiStage'),nav:$('navWifi')},agent:{stage:$('agentStage'),nav:$('navAgent')}};
var HASH={'#reminders':'rem','#wifi':'wifi','#agent':'agent'};
function pageFromHash(){return HASH[location.hash]||'main'}
S.page=pageFromHash();
function ui(){mainNav.hidden=false;editBtn.hidden=S.page!=='main';accShow(S.acct)}
function applyPage(){var prev=S.page;S.page=pageFromHash();
  Object.keys(PAGES).forEach(function(k){var p=PAGES[k],on=k===S.page;
    p.stage.hidden=!S.loggedIn||!on;p.nav.classList.toggle('on',on);
    if(on)p.nav.setAttribute('aria-current','page');else p.nav.removeAttribute('aria-current')});
  $('remAcct').hidden=!S.acct;$('remGuest').hidden=S.acct;
  document.body.classList.toggle('pw',S.page==='wifi');
  editBtn.hidden=!S.loggedIn||S.page!=='main';
  if(prev!==S.page)window.scrollTo(0,0);
  if(S.page!=='wifi')wifiClear();
  if(S.page!=='rem')tgClear();
  /* переход на раздел: данные грузятся всегда (REFRESH_MS ограничивает только возврат на вкладку); привязка Telegram приходит в ответе remLoad */
  if(S.acct&&S.page==='rem')remLoad();
  if(S.loggedIn&&S.page==='wifi')wifiLoad();
  if(S.loggedIn&&S.page==='main'&&prev!=='main')cbPage();
  agOnPage()}

/* ---------- аккаунт и гость ----------
   Без аккаунта сайт открывается в гостевом режиме: разделы работают, данные лежат в браузере (js/local.js), на сервер не уходят.
   Вход только через Google (кнопка в шапке: обычная ссылка, после возврата сайт открывается заново). */
var ENDED='Сессия закрыта: вы в гостевом режиме. Чтобы вернуться в аккаунт, войдите через Google.';
var GUEST_END='Сессия закончилась: вы в гостевом режиме. Правки сохранены в этом браузере. Чтобы вернуться в аккаунт, войдите через Google.';
/* кнопка «Войти через Google» в предложениях гостю (копия кнопки из шапки) */
function gButtons(){Array.prototype.forEach.call(document.querySelectorAll('[data-gbtn]'),function(box){
  var b=$('gBtn').cloneNode(true);b.removeAttribute('id');b.hidden=false;box.appendChild(b)})}
/* ---------- часовой пояс режима ----------
   Аккаунт: пояс приходит в GET /api/data (tz), меняется в настройках аккаунта или подсказкой (js/tzhint.js); по нему считаются месяц кэшбэка, слоты напоминаний, агент.
   Гость: пояс устройства; сменился (поездка) — строки агента пересчитываются по `at` (guestTzSync), метка g-tz. Пока ничего не пришло — Москва (time.js). */
function tzPaint(){var t=tzShort(curTz()),a=$('agTz'),r=$('remTz');
  if(r)r.textContent=t;
  if(a)a.textContent=(S.acct?'аккаунта':'устройства')+': '+t}
/* пояс режима поменялся (или пришёл с сервера иным): пересчитать всё, что от него зависит; fromServer — пояс прочитан, а не выбран здесь */
function tzApply(tz){var old=curTz();useTz(tz||DEFAULT_TZ);tzPaint();
  if(sameTz(old,curTz()))return;
  S.at={};cbTz();agTz();if(S.acct&&S.page==='rem')remLoad()}
function tzChanged(tz){tzApply(tz);tzHintCheck(curTz())}
/* гость: пояс устройства; метка g-tz и строки агента приводятся к нему до первого чтения агента */
function guestTzUse(){var d=deviceTz()||DEFAULT_TZ;guestTzSync(d);tzApply(d)}
/* открыть разделы: j — ответ GET /api/data (с сервера или из браузера) */
function openApp(j){startSession(j);S.loggedIn=true;loginRoot.innerHTML='';ui();applyPage();finishBoot()}
/* вход в аккаунт: при первом входе в этом браузере гостевые данные сливаются в аккаунт (merge.js), затем разделы открываются уже с итоговым кэшбэком */
var MERGED='Данные из гостевого режима добавлены в аккаунт.';
function openAcct(j){S.acct=true;accSetName(j&&j.name);useTz(j&&j.tz);tzPaint();
  mergeGuest(j).then(function(m){openApp(m&&m.j||j);tzHintCheck(curTz());if(m)cbNote(MERGED);joinTry()})}
function openGuest(){S.acct=false;guestTzUse();return api('GET','/api/data').then(function(r){return r.json()}).then(function(j){openApp(j);joinTry()})}
/* из аккаунта в гостя: выход, конец сессии (401), удаление аккаунта. snap — данные аккаунта, которые заменят гостевые: {cb, ag, wf}, каждая часть отдельно
   (cb — кэшбэк; ag — строки агента; wf — сеть Wi-Fi, null: у аккаунта сети нет, гостевая удаляется); часть без значения (null, у wf ещё и undefined) оставляет гостевые данные как были; snap=null — все остаются как были */
function toGuestMode(snap,notice){var g=snap||{},from=curTz(),dev=deviceTz()||DEFAULT_TZ;S.acct=false;S.at={};wifiForget();agClear();tgClear();pushClear();
  /* строки агента пришли по поясу аккаунта: в гостевой список они переходят по поясу устройства (`at` тот же) */
  if(g.ag)guestSetAg(g.ag,from,dev);else guestTzSync(dev);
  useTz(dev);tzPaint();tzHintCheck(null);
  if(g.wf!==undefined)guestSetWf(g.wf);
  toGuest(g.cb);ui();applyPage();if(notice)cbNote(notice)}
function boot(){net('GET','/api/data').then(function(r){
  if(r.status===401){if(S.ended){guestClear();ldel(PJ)}return openGuest()}
  if(!r.ok)throw 0;
  return r.json().then(openAcct)
}).catch(function(){loginRoot.innerHTML='<p class=\"empty\">Не удалось загрузить данные. Обновите страницу.</p>'})}
/* выход и удаление аккаунта: в браузере не остаётся ни данных аккаунта, ни прежних гостевых (на общем компьютере они ушли бы в следующий аккаунт) */
function leaveClean(){guestClear();ldel(PJ);toGuestMode(null)}
function unsavedOk(){return hasUnsaved()||agPending()?dlgConfirm('Есть несохранённые изменения. Выйти без сохранения?','Выйти'):Promise.resolve(true)}
function logout(){unsavedOk().then(function(ok){if(!ok)return;discardAll();
  function leave(){leaveClean()}
  pushForget().then(function(){return api('POST','/api/auth',{action:'logout'})}).then(leave,leave)})}
/* «Выйти на всех устройствах» (настройки аккаунта): при сбое остаёмся в аккаунте, чтобы не казалось, что остальные устройства вышли */
function logoutAll(){unsavedOk().then(function(ok){if(!ok)return;
  api('POST','/api/auth',{action:'logout-all'}).then(function(r){
    if(r.status===401){authLost();return}
    if(!r.ok)throw 0;
    discardAll();pushForget().then(leaveClean,leaveClean);dlgAlert('Вы вышли на всех устройствах. Пуш-уведомления на них отключены.')
  }).catch(function(){dlgAlert('Не получилось выйти на всех устройствах. Попробуйте позже.')})})}
/* сессия кончилась на ходу: обычное истечение сохраняет правки в браузере; закрытая сессия не оставляет ничего */
function authLost(){if(!S.acct)return;
  if(S.ended){discardAll();leaveClean();cbNote(ENDED)}
  else toGuestMode({cb:cbSnapshot(),ag:agSnapshot(),wf:wifiSnapshot()},GUEST_END)}

/* ---------- события вкладки ---------- */
document.addEventListener('visibilitychange',function(){
  if(document.visibilityState==='visible'){
    /* возврат на вкладку: каждый раздел обновляется не чаще раза в REFRESH_MS (api.js); ожидающая привязка Telegram проверяется сразу */
    if(!S.acct&&S.loggedIn){var d=deviceTz();if(d&&!sameTz(d,curTz())){guestTzSync(d);tzApply(d)}}
    else if(S.acct)tzHintCheck(curTz());
    cbVisible();
    if(S.acct&&S.page==='rem'){if(!fresh('rem'))remLoad();tgVisible()}
    if(S.loggedIn&&S.page==='wifi'&&!fresh('wifi'))wifiLoad();
    agVisible()
  }else{cbHidden();agLeave()}});
window.addEventListener('pagehide',function(){cbHidden();agLeave()});
window.addEventListener('hashchange',applyPage);
/* логотип не загрузился -> буква банка (без инлайнового onerror, чтобы работал строгий CSP) */
document.addEventListener('error',function(e){var t=e.target,b=t&&t.tagName==='IMG'&&t.parentNode;if(b&&(b.classList.contains('badge')||b.classList.contains('mb'))){b.classList.add('nologo');t.remove()}},true);

/* возврат со входа через Google: при отказе или ошибке сервер ведёт на /?gerr=<код>; текст берётся по коду из этого списка, из адреса ничего не выводится; параметр из адреса убирается всегда, для неизвестного кода сообщения нет */
var GERR={off:'Вход через Google пока не настроен.',denied:'Вход через Google отменён.',state:'Вход не удался: время вышло. Нажмите «Войти через Google» ещё раз.',rate:'Слишком много попыток входа. Попробуйте позже.',full:'Достигнут лимит пользователей.',fail:'Не удалось войти через Google. Попробуйте позже.'};
function googleBack(){var m=/[?&]gerr=([^&#]*)/.exec(location.search);if(!m)return;
  history.replaceState(null,'',location.pathname+location.hash);
  if(Object.prototype.hasOwnProperty.call(GERR,m[1]))dlgAlert(GERR[m[1]])}

/* соединение аккаунтов по ссылке /?join=<токен> (сервер: notes/account.md): адрес сразу очищается, токен ждёт в localStorage (`pj`, сутки, как сама ссылка),
   чтобы пережить вход через Google; соединяет запрос pair-join, как только есть аккаунт. Текст ошибок приходит с сервера. */
var PJ='pj',PJ_AGE=24*60*60*1000,PJ_RE=/^[A-Za-z0-9_-]{22}$/;
var PJ_GUEST='Чтобы соединить аккаунты, войдите через Google. Ссылка сохранена на сутки: после входа сайт спросит, соединять ли аккаунты.';
var PJ_ASK='Соединить аккаунты по ссылке? Приславший её увидит ваш кэшбэк, сможет ставить вам общие напоминания, а сети Wi-Fi вместе с паролями станут общими. Соглашайтесь, только если знаете, кто прислал ссылку.';
var joinAsked=false;
function dropParam(n){var q=location.search.replace(/^\?/,'').split('&').filter(function(p){return p&&p.split('=')[0]!==n}).join('&');
  history.replaceState(null,'',location.pathname+(q?'?'+q:'')+location.hash)}
function joinStore(){var m=/[?&]join=([^&#]*)/.exec(location.search);if(!m)return;dropParam('join');
  if(PJ_RE.test(m[1]))lset(PJ,JSON.stringify({t:m[1],at:Date.now()}))}
function joinToken(){try{var d=JSON.parse(ls(PJ));return d&&typeof d.t==='string'&&PJ_RE.test(d.t)&&Date.now()-d.at<PJ_AGE?d.t:null}catch(e){return null}}
/* окно сообщений одно на сайт: если там уже что-то показано (например, ошибка входа), ждём его закрытия */
function whenFree(fn){var d=$('welcome').open?$('welcome'):$('dlg');if(!d.open){fn();return}
  d.addEventListener('close',function h(){d.removeEventListener('close',h);whenFree(fn)})}
function joinTry(){var t=joinToken();if(!t){ldel(PJ);return}
  if(!S.acct){if(!joinAsked){joinAsked=true;whenFree(function(){dlgAlert(PJ_GUEST)})}return}
  /* ссылку мог прислать кто угодно: без согласия не соединяем; отказ выбрасывает токен */
  whenFree(function(){dlgConfirm(PJ_ASK,'Соединить').then(function(ok){if(!ok){ldel(PJ);return}if(S.acct)joinSend(t)})})}
function joinSend(t){
  net('POST','/api/auth',{action:'pair-join',token:t}).then(function(r){return r.json().catch(function(){return{}}).then(function(j){
    if(r.status===401)return;
    if(r.status===429){whenFree(function(){dlgAlert(j.error||'Слишком часто. Попробуйте позже.')});return}
    ldel(PJ);
    if(r.ok&&j.partner&&j.partner.linked){pairChanged(true);remPair();
      /* у двоих разные сети Wi-Fi (ответ wifi.choose): после сообщения откроется окно «Оставить мою / партнёра / обе» */
      var nm=nrm(j.partner.name)||'Helper User',ch=!!(j.wifi&&j.wifi.choose);
      if(S.page==='wifi')wifiLoad();
      whenFree(function(){dlgAlert('Ваш аккаунт соединён с аккаунтом '+nm+'.'+(ch?' У вас разные сети Wi-Fi: выберите, какие оставить.':'')).then(function(){if(ch)wifiChoose(j.wifi,nm)})})}
    else whenFree(function(){dlgAlert(typeof j.error==='string'&&j.error?j.error:'Не удалось соединить аккаунты. Попробуйте позже.')})})
  }).catch(function(){whenFree(function(){dlgAlert('Нет связи с сервером. Откройте ссылку ещё раз.')})})}

onAuthFail(authLost);
initCashback();initReminders();initWifi();initAgent();initTheme();initTg(remLoad);initPush(remWarnSync);initWelcome();
initAccount({logout:logout,logoutAll:logoutAll,tg:function(){if(S.page==='rem')remLoad()},gone:function(){discardAll();leaveClean();dlgAlert('Аккаунт удалён.')},pair:function(){pairChanged(false);remPair()},name:nameChanged,tz:function(tz,set,quiet){if(quiet)tzApply(tz);else tzChanged(tz)}});
initTzHint(function(tz){tzApply(tz)});
joinStore();
gButtons();boot();
googleBack();
