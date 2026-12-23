/* Пуши на это устройство: блок «Уведомления» на странице «Напоминания». Сервер: api/push.js. Только у аккаунта.
   Состояние спрашивается один раз за сессию (GET /api/push); «включено здесь» = адрес подписки браузера есть в списке аккаунта. */
import {$,esc} from './util.js';
import {api,S,authFail} from './api.js';

var P={st:null,busy:false,loading:false,gen:0},changed=function(){};

function supported(){return !!(navigator.serviceWorker&&window.PushManager&&typeof Notification!=='undefined')}
function msg(t){var m=$('pushMsg');if(m)m.textContent=t||''}
export function pushOn(){return !!(P.st&&P.st.any)}

function render(){var x=$('pushBox'),b=$('pushBody');if(!x||!b)return;
  x.classList.toggle('wait',!P.st||!P.st.key);
  if(!P.st||!P.st.key){b.innerHTML='';return}
  var t,btn='';
  if(!supported())t='Этот браузер не поддерживает уведомления. На iPhone они работают только в приложении, добавленном на экран «Домой».';
  else if(Notification.permission==='denied')t='Уведомления запрещены в настройках браузера или телефона для этого сайта.';
  else if(P.st.here){t='Напоминания приходят на это устройство.';
    btn='<div class="acts"><button class="btn" type="button" data-p="test">Проверить</button><button class="lnk" type="button" data-p="off">Выключить</button></div>'}
  else{t='Получайте напоминания уведомлениями на это устройство.';
    btn='<button class="addbtn" type="button" data-p="on">Включить уведомления</button>'}
  b.innerHTML='<p class="tgn">'+esc(t)+'</p>'+btn}

/* подписка этого браузера или null */
function localSub(){if(!supported())return Promise.resolve(null);
  return navigator.serviceWorker.getRegistration('/').then(function(reg){return reg?reg.pushManager.getSubscription():null}).catch(function(){return null})}

function apply(j,sub){var list=j&&Array.isArray(j.endpoints)?j.endpoints:[];
  P.st={key:typeof j.key==='string'?j.key:'',any:list.length>0,here:!!sub&&list.indexOf(sub.endpoint)>=0&&Notification.permission==='granted'};
  render();changed()}
function read(r){if(r.status===401){authFail();throw 0}
  return r.json().then(function(j){if(!r.ok)throw new Error(typeof j.error==='string'?j.error:'');return j})}
function fail(e){if(e!==0)msg((e&&e.name==='Error'&&e.message)||'Не получилось. Попробуйте позже.')}

export function pushLoad(){if(!S.acct||P.st||P.loading){render();return}
  P.loading=true;var g=P.gen;
  Promise.all([api('GET','/api/push').then(read),localSub()]).then(function(a){P.loading=false;if(g===P.gen)apply(a[0],a[1])})
    .catch(function(){P.loading=false})}

export function pushClear(){P.gen++;P.st=null;P.busy=false;P.loading=false;render();msg('')}

/* выход из аккаунта: это устройство больше не должно получать его напоминания. Не бросает. */
export function pushForget(){return localSub().then(function(sub){if(!sub)return;
  var ep=sub.endpoint;
  return api('DELETE','/api/push',{endpoint:ep}).catch(function(){}).then(function(){return sub.unsubscribe()})}).catch(function(){})}

function bytes(s){var b=atob(s.replace(/-/g,'+').replace(/_/g,'/')+'==='.slice((s.length+3)%4)),a=new Uint8Array(b.length);
  for(var i=0;i<b.length;i++)a[i]=b.charCodeAt(i);return a}
function ask(){return new Promise(function(res){var pr=Notification.requestPermission(res);if(pr&&pr.then)pr.then(res)})}

function enable(g){return ask().then(function(p){
  if(p!=='granted'){render();return}
  return navigator.serviceWorker.register('/sw.js').then(function(){return navigator.serviceWorker.ready}).then(function(reg){
    /* старая подписка могла быть на другой ключ сервера: оформляется заново */
    return reg.pushManager.getSubscription().then(function(old){return old?old.unsubscribe():null}).then(function(){
      return reg.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:bytes(P.st.key)})})
  }).then(function(sub){return api('POST','/api/push',{subscription:sub.toJSON()}).then(read).then(function(j){if(g===P.gen)apply(j,sub)})})})}

function disable(g){return localSub().then(function(sub){if(!sub)return;
  return api('DELETE','/api/push',{endpoint:sub.endpoint}).then(read).then(function(j){
    return sub.unsubscribe().then(function(){if(g===P.gen)apply(j,null)})})})}

function test(){return api('POST','/api/push',{test:true}).then(read).then(function(j){
  msg(j.ok?'Отправлено. Уведомление должно прийти через несколько секунд.':'Не получилось отправить. Выключите уведомления и включите снова.')})}

function run(f){if(P.busy)return;P.busy=true;msg('');var g=P.gen;
  f(g).then(function(){P.busy=false}).catch(function(e){P.busy=false;if(g===P.gen)fail(e)})}

/* onChange — вызывается, когда состояние стало известно или изменилось: страница обновляет предупреждение «не придут». */
export function initPush(onChange){changed=onChange||changed;var b=$('pushBody');if(!b)return;
  b.addEventListener('click',function(e){var el=e.target.closest&&e.target.closest('[data-p]');if(!el)return;
    var a=el.getAttribute('data-p');run(a==='on'?enable:a==='off'?disable:test)})}
