const CACHE = "mk-v2";
const OFFLINE_URL = "/offline";

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE).then((cache) => cache.addAll(["/", OFFLINE_URL]))
  );
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))
    )
  );
  self.clients.claim();
});

self.addEventListener("fetch", (event) => {
  if (event.request.mode === "navigate") {
    event.respondWith(
      fetch(event.request).catch(() =>
        caches.match(OFFLINE_URL).then((r) => r ?? Response.error())
      )
    );
  }
});

// Phone alerts: a menu change, or a meal reminder with its two buttons
self.addEventListener("push", (event) => {
  let d = {};
  try { d = event.data ? event.data.json() : {}; } catch { /* plain text */ }
  const options = {
    body: d.body || "The menu was updated.",
    icon: "/icons/icon-192.png",
    badge: "/icons/icon-192.png",
    tag: d.tag || "menu-update",
    renotify: true,
    data: { url: d.url || "/dashboard", slot: d.slot || null, date: d.date || null },
  };
  if (Array.isArray(d.actions) && d.actions.length) options.actions = d.actions.slice(0, 2);
  event.waitUntil(self.registration.showNotification(d.title || "My Kutumb Bhojan", options));
});

function openApp(url) {
  return self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((list) => {
    for (const c of list) {
      if ("focus" in c) { c.navigate(url).catch(() => {}); return c.focus(); }
    }
    return self.clients.openWindow(url);
  });
}

// "Ate as planned ✓": logged from here, without opening the app. If that cannot
// be done (signed out, no menu, no connection), the app opens at the voice log.
function logAsPlanned(data) {
  const fallback = (data && data.url) || "/log/say";
  return fetch("/api/log/planned", {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ slot: data.slot, date: data.date }),
  })
    .then((r) => r.json().then((j) => ({ ok: r.ok, j })))
    .then(({ ok, j }) => {
      if (!ok || !j.ok) return openApp(fallback);
      const what = j.already ? "It was already logged." : `Logged: ${(j.names || []).slice(0, 4).join(", ")}`;
      return self.registration.showNotification("Logged ✓", {
        body: what + " Tap to change anything.",
        icon: "/icons/icon-192.png",
        badge: "/icons/icon-192.png",
        tag: "meal-logged",
        data: { url: "/log" },
      });
    })
    .catch(() => openApp(fallback));
}

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const data = event.notification.data || {};
  if (event.action === "planned" && data.slot && data.date) {
    event.waitUntil(logAsPlanned(data));
    return;
  }
  event.waitUntil(openApp(data.url || "/dashboard"));
});
