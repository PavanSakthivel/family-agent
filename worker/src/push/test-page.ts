// A bare page for trying notifications on the test app, until the real app screen exists (M4).
// Served only when PUSH_TEST_PAGE is "1", which the live app never sets.

const SW = `self.addEventListener("push", (e) => {
  let n = null;
  try { n = e.data && e.data.json(); } catch {} // a test push from DevTools is plain text
  if (!n || !n.title) n = { title: (e.data && e.data.text()) || "Reminder", body: "" };
  e.waitUntil(self.registration.showNotification(n.title, { body: n.body, tag: n.tag, requireInteraction: true }));
});
self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  e.waitUntil(self.clients.matchAll({ type: "window" }).then((cs) => (cs.length ? cs[0].focus() : self.clients.openWindow("/push-test"))));
});`;

const MANIFEST = JSON.stringify({
  name: "Family Agent Test",
  short_name: "Agent Test",
  start_url: "/push-test",
  display: "standalone",
  background_color: "#ffffff",
  theme_color: "#1f6f5c",
});

const JS = `const $ = (id) => document.getElementById(id);
const say = (t) => { $("status").textContent = t; };
$("token").value = localStorage.getItem("token") || "";
const api = async (path, body) => {
  const token = $("token").value.trim();
  localStorage.setItem("token", token);
  const res = await fetch(path, { method: "POST", headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" }, body: JSON.stringify(body) });
  if (res.status === 401) throw new Error("That token is not known here. Use your test app token.");
  const data = await res.json().catch(() => ({}));
  if (!res.ok && !data.reply) throw new Error(data.error || "HTTP " + res.status);
  return data;
};
const bytes = (s) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
$("on").onclick = async () => {
  try {
    if (!("PushManager" in window)) throw new Error("This browser can't get notifications here. On an iPhone, tap Share, then Add to Home Screen, and open it from there.");
    say("Asking for permission...");
    if ((await Notification.requestPermission()) !== "granted") throw new Error("Notifications are blocked for this page. Allow them in the browser's site settings.");
    const { key } = await (await fetch("/api/push/key")).json();
    if (!key) throw new Error("The test app has no push key yet.");
    await navigator.serviceWorker.register("/push-test-sw.js");
    const reg = await navigator.serviceWorker.ready;
    const old = await reg.pushManager.getSubscription();
    if (old) await old.unsubscribe();
    const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: bytes(key) });
    await api("/api/push/subscribe", sub.toJSON());
    say("Notifications are on for this device.");
  } catch (e) {
    say(/push service/i.test(e.message) ? e.message + ". In Brave, turn on 'Use Google services for push messaging' in brave://settings/privacy, then restart it." : e.message);
  }
};
$("chat").onsubmit = async (ev) => {
  ev.preventDefault();
  const message = $("msg").value.trim();
  if (!message || $("send").disabled) return;
  $("send").disabled = true; // an answer takes a few seconds; a second tap would send it again
  $("reply").textContent = "...";
  try {
    $("reply").textContent = (await api("/api/chat", { message })).reply;
    $("msg").value = "";
  } catch (e) {
    $("reply").textContent = e.message;
  } finally {
    $("send").disabled = false;
  }
};`;

const HTML = `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Family Agent: notification test</title>
<link rel="manifest" href="/push-test.webmanifest">
<style>
body { font: 16px/1.5 system-ui, sans-serif; max-width: 30rem; margin: 2rem auto; padding: 0 1rem; }
label { display: block; margin-top: 1rem; }
input, button { font: inherit; padding: .6rem; width: 100%; box-sizing: border-box; margin-top: .4rem; }
#reply { white-space: pre-wrap; }
</style>
<h1>Notification test</h1>
<label>1. Your test app login token <input id="token" type="password" autocomplete="off"></label>
<label>2. Let this device get reminders <button id="on" type="button">Turn on notifications</button></label>
<p id="status" role="status"></p>
<form id="chat"><label>3. Set a reminder <input id="msg" placeholder="remind me to drink water in 2 minutes"></label><button id="send">Send</button></form>
<p id="reply" role="status"></p>
<script src="/push-test.js"></script>
</html>`;

const FILES: Record<string, [type: string, body: string]> = {
  "/push-test": ["text/html; charset=utf-8", HTML],
  "/push-test.js": ["text/javascript; charset=utf-8", JS],
  "/push-test-sw.js": ["text/javascript; charset=utf-8", SW],
  "/push-test.webmanifest": ["application/manifest+json", MANIFEST],
};

export function testPage(path: string): Response | null {
  const file = Object.hasOwn(FILES, path) ? FILES[path] : null;
  if (!file) return null;
  return new Response(file[1], {
    headers: {
      "Content-Type": file[0],
      "Cache-Control": "no-store",
      "Content-Security-Policy": "default-src 'self'; style-src 'unsafe-inline'; frame-ancestors 'none'",
    },
  });
}
