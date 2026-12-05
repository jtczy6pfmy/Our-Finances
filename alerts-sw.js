self.addEventListener('push', event => {
  let test = false;
  try { test = event.data?.json()?.test === true; } catch {}
  event.waitUntil(self.registration.showNotification('Our Finances', {
    body: test ? 'Your bill reminders are working on this device.' : 'You have unpaid bills due today or in two days. Open Our Finances to review.',
    tag: test ? 'finance-alert-test' : 'finance-bill-reminder',
    icon: new URL('./apple-touch-icon.png', self.registration.scope).href
  }));
});
self.addEventListener('notificationclick', event => {
  event.notification.close();
  event.waitUntil(self.clients.openWindow(new URL('./?alerts=1#bills', self.registration.scope).href));
});
