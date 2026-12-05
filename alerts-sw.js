self.addEventListener('push', event => {
  let test = false, slot = "";
  try {
    const data=event.data?.json();
    test=data?.test === true;
    if (/^\d{4}-\d{2}-\d{2}-(09|12|15|18)$/.test(data?.slot ?? "")) slot="-"+data.slot;
  } catch {}
  event.waitUntil(self.registration.showNotification('Our Finances', {
    body: test ? 'Your bill reminders are working on this device.' : 'You have unpaid bills due today or tomorrow. Open Our Finances to review.',
    tag: test ? 'finance-alert-test' : 'finance-bill-reminder'+slot,
    icon: new URL('./apple-touch-icon.png', self.registration.scope).href
  }));
});
self.addEventListener('notificationclick', event => {
  event.notification.close();
  event.waitUntil(self.clients.openWindow(new URL('./?alerts=1#bills', self.registration.scope).href));
});
