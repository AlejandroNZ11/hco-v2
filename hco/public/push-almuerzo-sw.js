/* eslint-disable no-restricted-globals */
// Se carga dentro del service worker de la PWA (vite.config.js → workbox.importScripts).
// Muestra los recordatorios push (almuerzo y tarjetas de anomalías) aunque la app esté cerrada y,
// al tocarlos, abre (o enfoca) la pantalla que indica el mensaje (data.url).

self.addEventListener("push", (event) => {
  let payload = {};
  try {
    payload = event.data ? event.data.json() : {};
  } catch {
    payload = { data: { body: event.data ? event.data.text() : "" } };
  }

  // FCM entrega { data: {...}, notification?: {...}, from, fcmMessageId }
  const data = payload.data || {};
  const notif = payload.notification || {};
  const titulo = data.title || notif.title || "Recordatorio de almuerzo";
  const cuerpo = data.body || notif.body || "No has enviado tu almuerzo.";
  const url = data.url || "/almuerzos/pedidos";

  event.waitUntil(
    self.registration.showNotification(titulo, {
      body: cuerpo,
      icon: data.icon || "/img/notif-almuerzo.png", // imagen grande (almuerzo por defecto; anomalías manda su propio icono)
      badge: "/img/badge-hco.png", // Android: silueta blanca sobre transparente (el sistema la pinta)
      tag: data.tag || "recordatorio-almuerzo",
      renotify: true,
      requireInteraction: true,
      vibrate: [200, 100, 200],
      data: { url },
    })
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const destino = new URL((event.notification.data && event.notification.data.url) || "/almuerzos/pedidos", self.location.origin).href;

  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((ventanas) => {
      for (const ventana of ventanas) {
        if (new URL(ventana.url).origin === self.location.origin && "focus" in ventana) {
          ventana.navigate(destino).catch(() => {});
          return ventana.focus();
        }
      }
      return self.clients.openWindow(destino);
    })
  );
});
