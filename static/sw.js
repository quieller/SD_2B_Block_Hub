const CACHE_NAME = "sd2b-shell-block-v11";
const OCR_CACHE = "sd2b-ocr-v1";
const SHELL_ASSETS = [
  "/",
  "/static/app.css",
  "/static/studio.css",
  "/static/studio.js",
  "/static/calm.css",
  "/static/motion.js",
  "/static/review.js",
  "/static/nearby.css",
  "/static/nearby.mjs",
  "/static/nearby-data.mjs",
  "/static/nearby-link.mjs",
  "/static/nearby-battle.mjs",
  "/static/qr-code.mjs",
  "/static/jsQR.js",
  "/static/geist.woff2",
  "/static/nunito.woff2",
  "/static/notes.js",
  "/static/notebook.js",
  "/static/notebook.css",
  "/static/pdf.min.mjs",
  "/static/pdf.worker.min.mjs",
  "/static/fflate.mjs",
  "/static/ilearn.js",
  "/static/app.js",
  "/static/calendar.js",
  "/static/tracker.js",
  "/static/library.js",
  "/static/planner.js",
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
          .filter((k) => k.startsWith("sd2b-shell-") && k !== CACHE_NAME)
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

  // No authenticated responses in the shared shell. The app handles class
  // downloads itself, with a per-account manifest and revision checks.
  if (!SHELL_ASSETS.includes(url.pathname)) return;
  event.respondWith(
    fetch(event.request).then(response => {
      if (response.status >= 500) throw new Error("Service unavailable");
      return response;
    }).catch(async () => {
      const saved = await caches.match(url.pathname,{cacheName:CACHE_NAME});
      return saved || new Response("Offline",{status:503});
    })
  );
});

self.addEventListener("push", (event) => {
  let data = { title: "2BYTE", body: "New update available", url: "/" };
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
  if (data.expiresAt && Date.now() >= data.expiresAt) return;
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
    self.registration.showNotification(data.title || "2BYTE", options).catch((err) => {
      console.warn("showNotification failed:", err);
      return self.registration.showNotification(data.title || "2BYTE", {
        body: data.body,
        icon: "/static/icon-192.png",
        data: { url: data.url || "/" },
      });
    })
  );
});

async function openMeeting(target) {
  // Android may keep an HTTPS openWindow inside Chrome instead of launching Meet.
  // Open the authenticated handoff immediately, preserving signed test parameters.
  if (self.navigator.userAgentData?.platform === "Android" || /Android/i.test(self.navigator.userAgent)) {
    const page = new URL(target, self.location.origin);
    page.searchParams.set("android", "1");
    return clients.openWindow(page.href);
  }
  let destination = "/";
  try {
    const response = await fetch("/api" + target, {
      credentials: "same-origin", cache: "no-store", redirect: "error"
    });
    if (response.ok) {
      const {url} = await response.json();
      if (typeof url === "string" && /^https:\/\/meet\.google\.com\/(?:[a-z]{3}-[a-z]{4}-[a-z]{3}|lookup\/[a-z0-9_-]{3,80})$/i.test(url)) {
        destination = url;
      }
    }
  } catch {
    // Keep the cached timetable accessible when the lookup is offline.
  }
  return clients.openWindow(destination);
}

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const target = (event.notification.data && event.notification.data.url) || "/";
  if (/^\/join\/(?:22\d{2}|course\/[^\s?#]+)(?:\?test=[a-zA-Z0-9_.-]+)?$/.test(target)) {
    event.waitUntil(openMeeting(target));
    return;
  }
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
