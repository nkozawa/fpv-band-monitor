// SPDX-License-Identifier: GPL-2.0-only
// Registers sw.js for COOP/COEP headers (static hosts) and offline PWA caching.
(function () {
  if (!('serviceWorker' in navigator)) return;
  if (location.protocol !== 'https:' && location.hostname !== 'localhost' && location.hostname !== '127.0.0.1') {
    return;
  }
  navigator.serviceWorker
    .register('./sw.js', { scope: './' })
    .then((reg) => {
      if (!window.crossOriginIsolated) {
        const reloadOnce = () => {
          if (sessionStorage.getItem('coi-reloaded')) return;
          sessionStorage.setItem('coi-reloaded', '1');
          location.reload();
        };
        if (navigator.serviceWorker.controller) {
          reloadOnce();
        } else {
          navigator.serviceWorker.addEventListener('controllerchange', reloadOnce, { once: true });
        }
      } else {
        sessionStorage.removeItem('coi-reloaded');
      }
      reg.update().catch(() => {});
    })
    .catch(() => {});
})();
