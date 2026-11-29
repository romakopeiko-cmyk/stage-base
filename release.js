'use strict';

const stageRelease = '2.2.11';

function startReleaseUpdates() {
  if (!('serviceWorker' in navigator)) return;
  const workers = navigator.serviceWorker;
  let activateRequested = false;
  let reloading = false;
  workers.addEventListener('controllerchange', () => {
    if (!activateRequested || reloading) return;
    reloading = true;
    location.reload();
  });

  function offerUpdate(waiting) {
    if (!waiting || !workers.controller || document.querySelector('#stage-update')) return;
    const banner = document.createElement('aside');
    banner.id = 'stage-update';
    banner.setAttribute('aria-live', 'polite');
    const label = document.createElement('span');
    label.textContent = 'Доступна нова версія Stage Base';
    const update = document.createElement('button');
    update.type = 'button';
    update.className = 'primary';
    update.textContent = 'Оновити';
    const working = () => document.querySelector('dialog[open]') ||
      [...document.querySelectorAll('video')].some(video => video.srcObject?.active) ||
      document.activeElement?.matches('input,textarea,select,[contenteditable="true"]');
    const activate = automatic => {
      if (activateRequested || !banner.isConnected) return;
      if (working()) {
        if (automatic) return;
        label.textContent = 'Збережіть або закрийте форму, потім оновіть застосунок.';
        return;
      }
      update.disabled = true;
      activateRequested = true;
      waiting.postMessage({ type: 'STAGE_ACTIVATE_UPDATE' });
      setTimeout(() => {
        if (reloading) return;
        activateRequested = false;
        update.disabled = false;
        label.textContent = 'Оновлення ще очікує. Спробуйте повторити.';
      }, 10000);
    };
    update.onclick = () => activate(false);
    // Renew on the next foreground visit, while leaving an open editor or camera intact.
    let wasHidden = document.hidden;
    document.addEventListener('visibilitychange', () => {
      if (wasHidden && !document.hidden) activate(true);
      wasHidden = document.hidden;
    });
    banner.append(label, update);
    document.body.append(banner);
  }

  workers.register('./offline.js', { updateViaCache: 'none' }).then(registration => {
    const observe = worker => {
      if (!worker) return;
      worker.addEventListener('statechange', () => {
        if (worker.state === 'installed') offerUpdate(registration.waiting || worker);
      });
    };
    offerUpdate(registration.waiting);
    observe(registration.installing);
    registration.addEventListener('updatefound', () => observe(registration.installing));
    let lastCheck = 0;
    const check = () => {
      if (document.hidden || !navigator.onLine || Date.now() - lastCheck < 15000) return;
      lastCheck = Date.now();
      registration.update().catch(() => {});
    };
    window.addEventListener('online', check);
    document.addEventListener('visibilitychange', check);
    setInterval(check, 60000);
    check();
  }).catch(error => console.warn('Stage Base: оновлення PWA недоступне', error));
}

startReleaseUpdates();
