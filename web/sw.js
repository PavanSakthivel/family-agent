// Service worker: opens the app without internet, and shows reminders.
const CACHE = "shell-1";
const SHELL = ["/", "/app.js", "/lib.js", "/push.js", "/strings.js", "/styles.css", "/manifest.webmanifest", "/icons/icon.svg", "/icons/icon-192.png"];
const WAIT_MS = 3000;

self.addEventListener("install", (e) => {
  e.waitUntil(
    caches.open(CACHE).then((c) => c.addAll(SHELL.map((url) => new Request(url, { cache: "reload" })))).then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()),
  );
});

// The newest version when there is internet, the saved one when there isn't or it is slow. Only the
// files above: answers from the API are private and never saved.
self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== self.location.origin) return;
  const key = url.pathname;
  if (SHELL.includes(key)) e.respondWith(newestOrSaved(e, key));
});

async function newestOrSaved(e, key) {
  const cache = await caches.open(CACHE);
  const fresh = fetch(e.request).then(async (res) => {
    if (res.ok && !res.redirected) await cache.put(key, res.clone());
    return res;
  });
  e.waitUntil(fresh.catch(() => {}));
  const slow = new Promise((done) => setTimeout(done, WAIT_MS));
  const res = await Promise.race([fresh, slow]).catch(() => null);
  if (res?.ok) return res;
  return (await cache.match(key)) ?? fresh;
}

self.addEventListener("push", (e) => {
  let n = null;
  try {
    n = e.data?.json();
  } catch {
    // plain text, e.g. a test push from the browser's developer tools
  }
  if (!n?.title) n = { title: e.data?.text() || "Reminder", body: "" };
  e.waitUntil(
    Promise.all([
      self.registration.showNotification(n.title, { body: n.body, tag: n.tag, icon: "/icons/icon-192.png", requireInteraction: true }),
      self.clients.matchAll({ type: "window" }).then((all) => all.forEach((c) => c.postMessage("reminder"))),
    ]),
  );
});

self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  e.waitUntil(self.clients.matchAll({ type: "window" }).then((all) => (all.length ? all[0].focus() : self.clients.openWindow("/"))));
});
