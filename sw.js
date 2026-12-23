// Сервис-воркер нужен для пушей о напоминаниях и уведомлений агента о сбросе (на Android и в установленном приложении
// `new Notification()` не работает, нужен `registration.showNotification()`). Ничего не кеширует и запросы не перехватывает.
self.addEventListener('install', function () { self.skipWaiting(); });
self.addEventListener('activate', function (e) { e.waitUntil(self.clients.claim()); });
self.addEventListener('push', function (e) {
  var d = {};
  try { d = e.data.json(); } catch (x) {}
  e.waitUntil(self.registration.showNotification(d.title || 'Personal Helper', {
    body: d.body || '', lang: 'ru', icon: '/Icons/icon-192.png', data: { url: d.url || '/' }
  }));
});
self.addEventListener('notificationclick', function (e) {
  e.notification.close();
  var url = e.notification.data && e.notification.data.url; // есть только у пушей; уведомления агента ведут на #agent
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function (list) {
    for (var i = 0; i < list.length; i++) if ('focus' in list[i]) {
      var c = list[i];
      return c.focus().then(function () { return url && c.navigate ? c.navigate(url).catch(function () {}) : null; });
    }
    return self.clients.openWindow(url || '/#agent');
  }));
});
