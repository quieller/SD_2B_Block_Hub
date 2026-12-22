const CACHE_NAME = "sd2b-shell-v27";
const OCR_CACHE = "sd2b-ocr-v1";
const MODULE_CACHE = "sd2b-modules-v1";
const SHELL_ASSETS = [
  "/",
  "/static/app.css",
  "/static/app.js",
  "/static/lecture.js",
  "/static/manifest.json",
  "/static/logo.png",
  "/static/icon-192.png",
  "/static/icon-512.png",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(SHELL_ASSETS))
  );
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((k) => k !== CACHE_NAME && k !== MODULE_CACHE && k !== OCR_CACHE)
          .map((k) => caches.delete(k))
      )
    )
  );
  self.clients.claim();
});

self.addEventListener("fetch", (event) => {
  if (event.request.method !== "GET") return;

  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith("/api/")) return;

  if (url.pathname.startsWith("/static/ocr/")) {
    event.respondWith(caches.match(event.request, { cacheName: OCR_CACHE })
      .then(cached => cached || fetch(event.request)));
    return;
  }

  if (url.pathname.startsWith("/modules/")) {
    if (url.searchParams.has("online")) return;
    event.respondWith(
      caches.open(MODULE_CACHE).then((cache) =>
        cache.match(event.request).then(
          (cached) =>
            cached ||
            fetch(event.request).then((res) => {
              if (res.ok) cache.put(event.request, res.clone());
              return res;
            })
        )
      )
    );
    return;
  }

  // Network-first for shell/navigation so updates appear promptly while staying offline-ready
  event.respondWith(
    fetch(event.request)
      .then((res) => {
        if (res.ok) {
          const copy = res.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(event.request, copy));
        }
        return res;
      })
      .catch(() =>
        caches.match(event.request).then((cached) => {
          if (cached) return cached;
          if (event.request.mode === "navigate") return caches.match("/");
          return new Response("Offline", { status: 503, statusText: "Offline" });
        })
      )
  );
});

self.addEventListener("push", (event) => {
  let data = { title: "SD - 2B", body: "New update available", url: "/" };
  if (event.data) {
    try {
      const parsed = event.data.json();
      if (parsed && typeof parsed === "object") data = { ...data, ...parsed };
    } catch (_) {
      try {
        const text = event.data.text();
        if (text) data.body = text;
      } catch (__) {}
    }
  }
  const options = {
    body: data.body,
    icon: "/static/icon-192.png",
    badge: "/static/icon-192.png",
    silent: false,
    vibrate: [250, 100, 250, 100, 400],
    tag: data.tag || `sd2b-${Date.now()}`,
    renotify: true,
    requireInteraction: true,
    data: { url: data.url || "/" },
  };
  event.waitUntil(
    self.registration.showNotification(data.title || "SD - 2B", options).catch((err) => {
      console.warn("showNotification failed:", err);
      return self.registration.showNotification(data.title || "SD - 2B", {
        body: data.body,
        icon: "/static/icon-192.png",
        data: { url: data.url || "/" },
      });
    })
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const target = (event.notification.data && event.notification.data.url) || "/";
  event.waitUntil(
    clients.matchAll({ type: "window", includeUncontrolled: true }).then((windowClients) => {
      for (const client of windowClients) {
        if (client.url.startsWith(self.location.origin) && "focus" in client) {
          client.navigate(target).catch(() => {});
          return client.focus();
        }
      }
      return clients.openWindow(target);
    })
  );
});
