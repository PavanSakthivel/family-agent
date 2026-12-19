// Service worker: opens the app without internet, and shows reminders.
// A fingerprint of the files below, set by `npm run web:version`. A new one makes phones fetch the whole app again.
const VERSION = "f6d88452d89d";
const CACHE = `shell-${VERSION}`;
const SHELL = ["/", "/app.js", "/lib.js", "/push.js", "/strings.js", "/styles.css", "/manifest.webmanifest", "/icons/icon.svg", "/icons/icon-192.png"];

async function version(files) {
  const text = await Promise.all(SHELL.map(async (path, i) => (path.endsWith(".png") ? "" : `${path}\n${(await files[i].clone().text()).replaceAll("\r", "")}\n`)));
  const sum = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text.join(""))));
  return [...sum].map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 12);
}

// All files or none: old and new ones don't work together. Right after a deploy the server can still hand out an old
// file; then this fails, the phone keeps the app it has, and the browser tries again the next time it is opened.
async function saveShell() {
  const files = await Promise.all(SHELL.map((path) => fetch(new Request(path, { cache: "reload" }))));
  if (!files.every((f) => f.ok)) throw new Error("could not fetch every file of the app");
  if ((await version(files)) !== VERSION) throw new Error("the files don't all belong to this version");
  const cache = await caches.open(CACHE);
  await Promise.all(SHELL.map((path, i) => cache.put(path, files[i])));
}

self.addEventListener("install", (e) => {
  e.waitUntil(saveShell().then(() => self.skipWaiting()));
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()),
  );
});

// The app's files come from the saved copy. Nothing else does: answers from the API are private and never saved.
self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== self.location.origin || !SHELL.includes(url.pathname)) return;
  e.respondWith(
    caches
      .open(CACHE)
      .then((cache) => cache.match(url.pathname))
      .then((saved) => saved ?? fetch(e.request)),
  );
});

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
