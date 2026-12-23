/* Аккаунт: вход через Google (кнопка в шапке), меню пользователя, окно «Настройки аккаунта», удаление аккаунта.
   Сервер (см. notes/account.md): GET /api/auth?action=google (переход на вход Google, обычная ссылка, без скриптов Google),
   POST /api/auth {action:'me'|'rename'|'delete'|'pair-link'|'pair-drop'}; отвязка Telegram — DELETE /api/tglink. Имя для шапки приходит в GET /api/data (поле name),
   поэтому лишних запросов при входе нет; «me» читается только при открытии окна. Часовой пояс аккаунта (tz, tzSet в ответах GET /api/data и «me») выбирается в этом же окне
   (POST /api/auth {action:'set-tz', tz}, js/tzhint.js); подсказка при расхождении с поясом устройства — там же. */
import {$,esc,opts,nrm,IC} from './util.js';
import {api,authFail} from './api.js';
import {dlgConfirm,dlgAlert} from './dialogs.js';
import {wifiChoose,wifiPairState} from './wifi.js';
import {DEFAULT_TZ,deviceTz,sameTz} from './tz.js';
import {tzChoices,tzPick,tzShort} from './tzlist.js';
import {postTz} from './tzhint.js';

var DEF='Helper User',WORD='удалить',NAME_MAX=32;
var TOKEN=/^[A-Za-z0-9_-]{22}$/,SENT='Ссылка отправлена. Она одноразовая и действует 24 часа.',COPIED='Ссылка скопирована. Отправьте её второму человеку: она одноразовая и действует 24 часа.',MANUAL='Скопируйте ссылку и отправьте её второму человеку: она одноразовая и действует 24 часа.';
var A={name:'',me:null,gen:0,edit:false,busy:false,link:'',pmsg:'',perr:'',manual:false,wfp:null,tmsg:'',terr:''},cb={logout:function(){},logoutAll:function(){},tg:function(){},gone:function(){},pair:function(){},name:function(){},tz:function(){}};
var uBtn,navA,uMenu,acct,del;
/* запрос окна: обрыв сети (reject у fetch) помечается .net; любая другая ошибка в обработчике — ошибка страницы, а не «нет связи» */
var NET='Нет связи с сервером',BUG='Ошибка на странице. Обновите её и попробуйте ещё раз.';
function req(m,u,b){return api(m,u,b).catch(function(e){var x=new Error('network');x.net=true;throw x})}
function fail(e){if(e&&e.net)return NET;try{console.error(e)}catch(_){}return BUG}

/* ---------- имя в шапке ---------- */
function label(){return A.name||DEF}
function paintName(){var a=$('uName'),b=$('acName');if(a)a.textContent=label();if(b)b.textContent=label()}
export function accSetName(n){A.name=nrm(n).slice(0,NAME_MAX);paintName()}
/* имя для показа («Helper User», если не задано): подпись своей колонки в кэшбэке соединённых аккаунтов */
export function accName(){return label()}

/* ---------- шапка: вошёл / не вошёл ---------- */
export function accShow(on){$('uWrap').hidden=!on;$('navAcct').hidden=!on;$('gBtn').hidden=on;
  if(!on){menuClose(false);A.gen++;A.me=null;A.edit=false;A.busy=false;pairReset();
    if(acct&&acct.open)acct.close();if(del&&del.open)del.close();accSetName('')}}

/* ---------- меню пользователя ---------- */
/* кнопка меню: на телефоне «Аккаунт» в нижней панели (navAcct), на компьютере кнопка с именем в шапке (uBtn); меню одно и то же */
function trig(){return navA&&getComputedStyle(navA).display!=='none'?navA:uBtn}
function setExp(v){uBtn.setAttribute('aria-expanded',v);if(navA)navA.setAttribute('aria-expanded',v)}
function menuPlace(){var nv=document.querySelector('.nav');uMenu.style.bottom=trig()===navA&&nv?Math.round(window.innerHeight-nv.getBoundingClientRect().top+8)+'px':''}
function menuOpen(first){menuPlace();uMenu.hidden=false;setExp('true');
  if(first){var f=uMenu.querySelector('button');if(f)f.focus()}}
function menuClose(focus){if(!uMenu||uMenu.hidden)return;uMenu.hidden=true;setExp('false');if(focus)trig().focus()}
function menuKey(e){var it=uMenu.querySelectorAll('button'),i=Array.prototype.indexOf.call(it,document.activeElement);
  if(e.key==='ArrowDown'){e.preventDefault();it[(i+1)%it.length].focus()}
  else if(e.key==='ArrowUp'){e.preventDefault();it[(i-1+it.length)%it.length].focus()}}

/* ---------- окно «Настройки аккаунта» ---------- */
function pairReset(){A.link='';A.pmsg='';A.perr='';A.manual=false;A.wfp=null;A.tmsg='';A.terr=''}
function pname(){var p=A.me&&A.me.partner;return nrm(p&&p.name)||DEF}
/* общий Wi-Fi: выбор при соединении не сделан (A.wfp — состояние от сервера), кнопка открывает окно выбора */
function wfRow(){return A.wfp?'<div class="av wfp"><span class="vn">Сети Wi-Fi<span class="mut sub">у вас разные списки, общий пока не выбран</span></span><button class="btn" type="button" data-a="wfpick">Выбрать</button></div>':''}
function pairRow(){var p=A.me.partner,h='<div class="ar pr"><div class="al">Соединить аккаунты</div>';
  if(p&&p.linked)return h+'<div class="av"><span class="vn">'+esc(pname())+'<span class="mut sub">аккаунт соединён</span></span><button class="btn" type="button" data-a="pdrop">Разорвать</button></div>'+wfRow()+'<p class="err" id="pErr" role="alert">'+esc(A.perr)+'</p></div>';
  return h+'<div class="av"><span class="vn mut">Общие кэшбэки и напоминания</span><button class="btn" type="button" data-a="share">Поделиться</button></div>'+
    '<p class="ahint" id="pOk" role="status">'+esc(A.pmsg||'Отправьте второму человеку ссылку: она одноразовая и действует 24 часа.')+'</p>'+
    (A.manual&&A.link?'<input id="pLink" readonly aria-label="Ссылка для соединения" spellcheck="false">':'')+
    '<p class="err" id="pErr" role="alert">'+esc(A.perr)+'</p></div>'}
function head(){return '<div class="ah"><h2 id="acctH">Настройки аккаунта</h2><button class="x" type="button" data-a="close" aria-label="Закрыть">'+IC.x+'</button></div>'}
function nameRow(){
  if(A.edit)return '<div class="ar"><label class="al" for="acIn">Отображаемое имя</label><input id="acIn" maxlength="'+NAME_MAX+'" autocomplete="nickname" spellcheck="false">'+
    '<p class="ahint">До '+NAME_MAX+' символов. Пустое имя вернёт «'+DEF+'».</p><p class="err" id="acErr" role="alert"></p>'+
    '<div class="acts"><button class="btn" type="button" data-a="cancel">Отмена</button><button class="done" type="button" data-a="save">Сохранить</button></div></div>';
  return '<div class="ar"><div class="al">Отображаемое имя</div><div class="av"><span class="vn" id="acName"></span><button class="btn" type="button" data-a="rename">Изменить</button></div></div>'}
/* часовой пояс: список (tzlist.js), строка «Пояс устройства», если он другой; смена сразу уходит на сервер */
function tzRow(){var m=A.me,dev=deviceTz(),ch=tzChoices(m.tz,dev),
    h='<div class="ar"><label class="al" for="acTz">Часовой пояс</label><select id="acTz" aria-describedby="tzOk"'+(A.busy?' disabled':'')+'>'+opts(ch,tzPick(ch,m.tz),'Выберите пояс')+'</select>'+
    '<p class="ahint" id="tzOk" role="status">'+esc(A.tmsg||(m.tzSet?'Напоминания и агент считаются по этому поясу.':'Пока не выбран: по умолчанию Москва. Напоминания и агент считаются по этому поясу.'))+'</p>';
  if(dev&&!sameTz(dev,m.tz))h+='<div class="av"><span class="vn mut">Пояс устройства: '+esc(tzShort(dev))+'</span><button class="btn" type="button" data-a="tzdev">Выбрать</button></div>';
  return h+'<p class="err" id="tzErr" role="alert">'+esc(A.terr)+'</p></div>'}
function body(){var m=A.me;
  return head()+nameRow()+tzRow()+
    '<div class="ar"><div class="al">Email</div><div class="av"><span class="vn">'+(m.email?esc(m.email):'<span class="mut">не указан</span>')+'</span></div></div>'+
    '<div class="ar"><div class="al">Account ID</div><div class="av"><code class="vid">'+esc(m.id)+'</code></div></div>'+
    (m.tg?'<div class="ar"><div class="al">Telegram</div><div class="av"><span class="vn">'+(m.tg.username?'@'+esc(m.tg.username):'<span class="mut">привязан</span>')+'</span><button class="btn" type="button" data-a="unlink">Отвязать</button></div></div>':'')+
    pairRow()+
    '<div class="ar"><div class="al">Безопасность</div><div class="av"><span class="vn mut">Если устройство потеряно или вход остался на чужом</span><button class="btn" type="button" data-a="outall">Выйти на всех устройствах</button></div></div>'+
    '<div class="dz"><button class="done danger" type="button" data-a="del">ПЕРМАНЕНТНОЕ УДАЛЕНИЕ АККАУНТА</button><p>Аккаунт и все его данные будут удалены без возможности восстановления.</p></div>'}
function render(){if(!A.me)return;acct.innerHTML=body();paintName();
  var pl=$('pLink');if(pl){pl.value=A.link;pl.focus();pl.select()}
  if(A.edit){var i=$('acIn');i.value=A.name;i.focus();i.select();
    i.addEventListener('keydown',function(e){if(e.key==='Enter'){e.preventDefault();save()}})}}
function focusBtn(a){var b=acct.querySelector('[data-a="'+a+'"]');if(b)b.focus()}

function openSettings(){var g=++A.gen;A.me=null;A.edit=false;A.busy=false;pairReset();
  acct.innerHTML=head()+'<p class="mut" role="status">Загрузка…</p>';if(!acct.open)acct.showModal();
  req('POST','/api/auth',{action:'me'}).then(function(r){return r.json().catch(function(){return null}).then(function(j){
    if(g!==A.gen||!acct.open)return;
    if(r.status===401){authFail();return}
    if(!r.ok||!j||typeof j.id!=='string'){acct.innerHTML=head()+'<p class="err" role="alert">Не удалось загрузить данные аккаунта. Попробуйте позже.</p>';return}
    var t=j.tg&&j.tg.linked?{id:String(j.tg.id==null?'':j.tg.id),username:typeof j.tg.username==='string'?j.tg.username:''}:null;
    var pr=j.partner&&j.partner.linked?{linked:true,name:typeof j.partner.name==='string'?j.partner.name:''}:{linked:false};
    A.me={id:j.id,email:typeof j.email==='string'?j.email:'',tg:t,partner:pr,tz:typeof j.tz==='string'?j.tz:DEFAULT_TZ,tzSet:j.tzSet===true};
    cb.tz(A.me.tz,A.me.tzSet,true); /* пояс мог смениться на другом устройстве */
    if(typeof j.name==='string')accSetName(j.name);
    render();
    /* соединённый аккаунт: если выбор сетей Wi-Fi не сделан, в строке «Соединить аккаунты» появляется «Выбрать» */
    if(pr.linked)wifiPairState().then(function(s){if(g!==A.gen||!acct.open||!A.me||!A.me.partner.linked)return;A.wfp=s;if(s&&!A.edit)render()})})
  }).catch(function(e){var m=fail(e);if(g===A.gen&&acct.open)acct.innerHTML=head()+'<p class="err" role="alert">'+m+'</p>'})}

function save(){var inp=$('acIn'),er=$('acErr');if(!inp||A.busy)return;
  var v=nrm(inp.value);
  if(v.length>NAME_MAX){er.textContent='Не больше '+NAME_MAX+' символов';return}
  if(/[\u0000-\u001f\u007f]/.test(v)){er.textContent='Уберите служебные символы';return}
  A.busy=true;er.textContent='';var g=A.gen;
  req('POST','/api/auth',{action:'rename',name:v}).then(function(r){return r.json().catch(function(){return{}}).then(function(j){
    A.busy=false;if(g!==A.gen)return;
    if(r.status===401){authFail();return}
    if(!r.ok||typeof j.name!=='string'){var e2=$('acErr');if(e2)e2.textContent=j.error||'Не получилось сохранить. Попробуйте позже.';return}
    accSetName(j.name);A.edit=false;render();focusBtn('rename');cb.name()})
  }).catch(function(e){A.busy=false;var m=fail(e),e3=$('acErr');if(g===A.gen&&e3)e3.textContent=m})}

/* смена пояса: ответ применяется, даже если окно уже закрыли (пояс на сервере сменился: сайт должен пересчитаться) */
function setTz(tz){if(A.busy||!A.me)return;
  A.busy=true;A.terr='';A.tmsg='';var g=A.gen;render();focusId('acTz');
  postTz(tz).then(function(r){A.busy=false;
    if(r.ok){if(A.me){A.me.tz=r.tz;A.me.tzSet=true}cb.tz(r.tz,true);
      if(g===A.gen&&A.me){A.tmsg='Сохранено ✓';render();focusId('acTz')}return}
    if(g===A.gen&&A.me){A.terr=r.error;render();focusId('acTz')}})}
function focusId(id){var e=$(id);if(e&&!e.disabled)e.focus()}

function unlink(){
  dlgConfirm('Отвязать Telegram? Напоминания перестанут приходить, пока не привяжете снова.').then(function(ok){
    if(!ok||!A.me)return;var g=A.gen;A.busy=true;
    req('DELETE','/api/tglink').then(function(r){A.busy=false;if(g!==A.gen)return;
      if(r.status===401){authFail();return}
      if(!r.ok){dlgAlert('Не получилось отвязать. Попробуйте позже.');return}
      A.me.tg=null;render();cb.tg()
    }).catch(function(e){A.busy=false;var m=fail(e);if(g===A.gen)dlgAlert(m)})})}

/* ---------- соединение аккаунтов: «Поделиться» и «Разорвать» ---------- */
/* меню «Поделиться» только на телефоне (основной указатель — палец), на компьютере ссылка идёт в буфер */
function canShare(){return !!(navigator.share&&window.matchMedia&&window.matchMedia('(pointer:coarse)').matches)}
function pairShown(msg,err,man){A.pmsg=msg||'';A.perr=err||'';A.manual=!!man;render();focusBtn('share')}
function copyLink(url){var c;try{c=navigator.clipboard&&navigator.clipboard.writeText?navigator.clipboard.writeText(url):Promise.reject()}catch(e){c=Promise.reject(e)}
  return c.then(function(){pairShown(COPIED)},function(){pairShown(MANUAL,'',true)})}
function sendLink(url){var g=A.gen;
  if(canShare()){var p;try{p=navigator.share({title:'Personal Helper',text:'Соединить аккаунты в Personal Helper',url:url})}catch(e){p=Promise.reject(e)}
    p.then(function(){if(g===A.gen)pairShown(SENT)},function(e){if(g!==A.gen)return;
      if(e&&e.name==='AbortError'){pairShown('','');return}
      copyLink(url)})}
  else copyLink(url)}
function share(){
  if(A.link){sendLink(A.link);return}
  A.busy=true;var g=A.gen;
  req('POST','/api/auth',{action:'pair-link'}).then(function(r){return r.json().catch(function(){return{}}).then(function(j){
    A.busy=false;if(g!==A.gen)return;
    if(r.status===401){authFail();return}
    if(r.status===409&&j.code==='paired'){openSettings();return}
    if(!r.ok||typeof j.token!=='string'||!TOKEN.test(j.token)){pairShown('',j.error||'Не получилось создать ссылку. Попробуйте позже.');return}
    A.link=location.origin+'/?join='+j.token;sendLink(A.link)})
  }).catch(function(e){A.busy=false;var m=fail(e);if(g===A.gen)pairShown('',m)})}
function drop(){
  dlgConfirm('Разорвать связь с аккаунтом «'+pname()+'»? Вы перестанете видеть данные друг друга. Общие напоминания будут удалены у обоих; личные останутся.').then(function(ok){
    if(!ok||!A.me||A.busy)return;var g=A.gen;A.busy=true;
    req('POST','/api/auth',{action:'pair-drop'}).then(function(r){A.busy=false;if(g!==A.gen)return;
      if(r.status===401){authFail();return}
      if(!r.ok){A.perr='Не получилось разорвать связь. Попробуйте позже.';render();focusBtn('pdrop');return}
      A.me.partner={linked:false};pairReset();render();focusBtn('share');cb.pair()
    }).catch(function(e){A.busy=false;var m=fail(e);if(g===A.gen){A.perr=m;render();focusBtn('pdrop')}})})}

function pickWifi(){var s=A.wfp;if(!s)return;
  wifiChoose(s,pname(),function(){A.wfp=null;if(A.me&&acct.open){render();focusBtn('pdrop')}})}

function onAcct(e){var el=e.target.closest&&e.target.closest('[data-a]');if(!el)return;var a=el.getAttribute('data-a');
  if(a==='close'){acct.close();return}
  if(A.busy||!A.me)return;
  if(a==='rename'){A.edit=true;render()}
  else if(a==='cancel'){A.edit=false;render();focusBtn('rename')}
  else if(a==='save')save();
  else if(a==='unlink')unlink();
  else if(a==='share')share();
  else if(a==='tzdev'){var dv=deviceTz();if(dv)setTz(dv)}
  else if(a==='pdrop')drop();
  else if(a==='wfpick')pickWifi();
  else if(a==='outall')outAll();
  else if(a==='del')openDel()}

function outAll(){
  dlgConfirm('Выйти на всех устройствах, включая это? Войти снова можно через Google. Данные аккаунта не удаляются.','Выйти').then(function(ok){
    if(!ok||!A.me)return;acct.close();cb.logoutAll()})}

/* ---------- удаление аккаунта: нужно ввести слово «удалить» ---------- */
function openDel(){
  del.innerHTML='<h2 id="delH">Удалить аккаунт навсегда?</h2>'+
    '<p>Будут безвозвратно удалены аккаунт и все его данные: кэшбэки, напоминания, Wi-Fi, агент и привязка Telegram. Отменить это нельзя.</p>'+
    '<label for="delIn">Для подтверждения введите слово «'+WORD+'»</label>'+
    '<input id="delIn" autocomplete="off" autocapitalize="none" spellcheck="false">'+
    '<p class="err" id="delErr" role="alert"></p>'+
    '<div class="acts"><button class="btn" type="button" data-d="no">Отмена</button><button class="done danger" id="delGo" type="button" data-d="go" disabled>Удалить навсегда</button></div>';
  del.showModal();$('delIn').focus()}
function delOk(){var i=$('delIn');return !!i&&nrm(i.value).toLowerCase()===WORD}
function doDelete(){var er=$('delErr'),go=$('delGo');if(A.busy||!delOk())return;
  A.busy=true;go.disabled=true;er.textContent='';
  req('POST','/api/auth',{action:'delete',confirm:WORD}).then(function(r){return r.json().catch(function(){return{}}).then(function(j){
    A.busy=false;
    if(r.status===401){del.close();authFail();return}
    if(!r.ok){er.textContent=j.error||'Не получилось удалить. Попробуйте позже.';go.disabled=!delOk();return}
    del.close();if(acct.open)acct.close();cb.gone()})
  }).catch(function(e){A.busy=false;er.textContent=fail(e);go.disabled=!delOk()})}

/* клик по затемнению (за пределами окна) закрывает окно */
function backdrop(d){d.addEventListener('click',function(e){if(e.target!==d)return;var r=d.getBoundingClientRect();
  if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)d.close()})}

/* h: {logout, tg, gone, pair, name, tz} — действия каркаса (main.js): выход, «привязка Telegram изменилась», «аккаунт удалён», «связь с аккаунтом разорвана», «имя изменено»,
   «пояс аккаунта изменён или прочитан с сервера» (tz, tzSet, quiet: true, когда пояс просто прочитан) */
export function initAccount(h){
  cb.logout=h.logout||cb.logout;cb.logoutAll=h.logoutAll||cb.logoutAll;cb.tg=h.tg||cb.tg;cb.gone=h.gone||cb.gone;cb.pair=h.pair||cb.pair;cb.name=h.name||cb.name;cb.tz=h.tz||cb.tz;
  uBtn=$('uBtn');navA=$('navAcct');uMenu=$('uMenu');acct=$('acctDlg');del=$('delDlg');
  uBtn.addEventListener('click',function(){if(uMenu.hidden)menuOpen(false);else menuClose(false)});
  uBtn.addEventListener('keydown',function(e){if(e.key==='ArrowDown'&&uMenu.hidden){e.preventDefault();menuOpen(true)}});
  navA.addEventListener('click',function(){if(uMenu.hidden)menuOpen(false);else menuClose(false)});
  navA.addEventListener('keydown',function(e){if(e.key==='ArrowUp'&&uMenu.hidden){e.preventDefault();menuOpen(true)}});
  uMenu.addEventListener('keydown',menuKey);
  uMenu.addEventListener('click',function(e){var el=e.target.closest&&e.target.closest('[data-u]');if(!el)return;
    var a=el.getAttribute('data-u');menuClose(false);
    if(a==='settings')openSettings();else if(a==='logout')cb.logout()});
  document.addEventListener('click',function(e){if(!uMenu.hidden&&!$('uWrap').contains(e.target)&&!navA.contains(e.target))menuClose(false)});
  document.addEventListener('keydown',function(e){if(e.key==='Escape'&&!uMenu.hidden)menuClose(true)});
  acct.addEventListener('click',onAcct);backdrop(acct);
  acct.addEventListener('change',function(e){if(e.target.id==='acTz'&&e.target.value&&A.me&&!sameTz(e.target.value,A.me.tz))setTz(e.target.value)});
  acct.addEventListener('close',function(){A.edit=false;A.gen++;if(!$('uWrap').hidden)trig().focus()});
  del.addEventListener('click',function(e){var el=e.target.closest&&e.target.closest('[data-d]');if(!el)return;
    if(el.getAttribute('data-d')==='no')del.close();else doDelete()});
  del.addEventListener('input',function(){var go=$('delGo');if(go&&!A.busy)go.disabled=!delOk()});
  del.addEventListener('keydown',function(e){if(e.key==='Enter'&&e.target.id==='delIn'){e.preventDefault();doDelete()}});
  backdrop(del)}
