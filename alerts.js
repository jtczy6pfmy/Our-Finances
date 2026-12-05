{
  const configured = new URL(location.href).searchParams.get('alerts') === '1';
  const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  if (configured) {
    const manifest = document.createElement('link');
    manifest.rel = 'manifest';
    manifest.href = './alerts.webmanifest';
    document.head.append(manifest);
    document.querySelector('meta[name="apple-mobile-web-app-capable"]').content = 'yes';
  }

  document.addEventListener('DOMContentLoaded', async () => {
    if (configured && location.hash === '#bills') show('bills');
    const banner = document.createElement('aside');
    banner.className = 'card';
    banner.setAttribute('aria-label', 'Bill reminders');
    const title = document.createElement('strong');
    title.textContent = 'Bill reminders';
    const status = document.createElement('p');
    status.setAttribute('role', 'status');
    banner.append(title, status);
    document.querySelector('main').append(banner);

    if (!configured) {
      status.textContent = 'Use a separate Home Screen web app for lock-screen alerts. Keep this Safari shortcut.';
      const setup = document.createElement('a');
      setup.href = './?alerts=1';
      setup.textContent = 'Open alert setup';
      banner.append(setup);
      return;
    }
    if (!standalone || !('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
      status.textContent = 'In Safari, use Share → Add to Home Screen and turn on Open as Web App if shown. Then open Finances Alerts from its new icon.';
      return;
    }
    const action = document.createElement('button');
    action.type = 'button';
    action.hidden = true;
    banner.append(action);
    let registration;
    let enrolled = false;
    let applicationKey, previousSubscription, preparedHousehold;
    const invoke = async body => {
      if (!cloud || !cloudHousehold) throw new Error('Connect this copy to your existing household in Settings first.');
      const {data,error} = await cloud.functions.invoke('bill-alerts',{body});
      if (error || !data?.ok) throw new Error('The reminder service could not confirm this action. Try again later.');
      return data;
    };
    const register = async sub => {
      await invoke({action:'register', subscription:sub.toJSON()});
      enrolled = true;
      status.textContent = 'Reminders are on. The app checks for unpaid bills at 9 a.m., noon, 3 p.m., and 6 p.m. Eastern on your household’s scheduled reminder days.';
      action.textContent = 'Send a test alert';
    };
    action.onclick = async () => {
      if (!cloudHousehold) {
        status.textContent = 'Connect this copy in Settings first. Keep your existing Safari shortcut connected for device approval.';
        show('settings');
        return;
      }
      action.disabled = true;
      try {
        if (!enrolled) {
          if (Notification.permission === 'denied') throw new Error('Notifications are off for this device. You can change permission in Apple Settings.');
          if (!applicationKey || preparedHousehold !== cloudHousehold) {
            await prepare();
            return;
          }
          // This call directly follows the tap. Apple presents its one-time prompt.
          const sub = previousSubscription || await registration.pushManager.subscribe({
            userVisibleOnly:true,applicationServerKey:applicationKey
          });
          previousSubscription = sub;
          await register(sub);
        } else {
          const sub = await registration.pushManager.getSubscription();
          await invoke({action:'test',endpoint:sub?.endpoint});
          status.textContent = 'Test sent. Check Notification Center on this device.';
        }
      } catch (e) { status.textContent = e.message; }
      finally { action.disabled = false; }
    };
    let preparing = false, nextRetry = 0;
    const prepare = async () => {
      if (!cloudHousehold || preparing || preparedHousehold === cloudHousehold || Date.now() < nextRetry) return;
      preparing = true;
      try {
        const household = cloudHousehold;
        const {key} = await invoke({action:'key'});
        const raw = atob(key.replace(/-/g,'+').replace(/_/g,'/') + '='.repeat((4-key.length%4)%4));
        applicationKey = Uint8Array.from(raw,c=>c.charCodeAt(0));
        previousSubscription = await registration.pushManager.getSubscription();
        preparedHousehold = household;
        if (previousSubscription && Notification.permission === 'granted') await register(previousSubscription);
        else status.textContent = 'Allow Apple notifications once on this device. There is no separate reminder setting.';
      } catch (e) {
        nextRetry = Date.now() + 30000;
        status.textContent = e.message;
      }
      finally { preparing = false; }
    };
    try {
      registration = await navigator.serviceWorker.register('./alerts-sw.js');
      registration = await navigator.serviceWorker.ready;
      window.financeRemoveAlerts = async () => {
        const sub = await registration.pushManager.getSubscription();
        if (!sub) return;
        try { await invoke({action:'unregister',endpoint:sub.endpoint}); } catch {}
        await sub.unsubscribe();
        applicationKey = previousSubscription = preparedHousehold = null;
        enrolled = false;
        action.textContent = 'Allow Apple notifications';
      };
      status.textContent = 'Connect this copy in Settings before allowing notifications.';
      action.textContent = 'Allow Apple notifications';
      action.hidden = false;
      await prepare();
      setInterval(() => { if (!action.disabled && cloudHousehold && preparedHousehold !== cloudHousehold) prepare(); }, 5000);
    } catch { status.textContent = 'This device could not start Apple notifications.'; }
  });
}
