// Signing this phone up for reminders. Errors carry the name of the text to show (strings.js).
import { base64UrlToBytes, sameBytes } from "./lib.js";

const problem = (name) => Object.assign(new Error(name), { show: name });
const supported = () => "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;

/** "unsupported", "denied", "off" or "on" for this phone. */
export async function pushState() {
  if (!supported()) return "unsupported";
  if (Notification.permission === "denied") return "denied";
  if (Notification.permission !== "granted") return "off";
  const reg = await navigator.serviceWorker.getRegistration();
  return (await reg?.pushManager.getSubscription()) ? "on" : "off";
}

/** Must be called straight from a tap: an iPhone only asks for permission then. */
export async function turnOnPush(api) {
  if (!supported()) throw problem("pushUnsupported");
  if ((await Notification.requestPermission()) !== "granted") throw problem("pushDenied");
  await subscribe(api);
}

/**
 * Every time the app opens: tell the server about this phone again, in case it lost it or someone else signed in here.
 * Only when notifications were already allowed, so it never asks anything.
 */
export async function refreshPush(api) {
  if ((await pushState()) === "on") await subscribe(api);
}

async function subscribe(api) {
  const { key } = await api("/api/push/key");
  if (!key) throw problem("pushNotReady");
  const reg = await navigator.serviceWorker.ready;
  const bytes = base64UrlToBytes(key);
  let sub = await reg.pushManager.getSubscription();
  if (sub && sub.options.applicationServerKey && !sameBytes(sub.options.applicationServerKey, bytes)) {
    await sub.unsubscribe(); // made for another server key, so nothing would arrive
    sub = null;
  }
  try {
    sub ??= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: bytes });
  } catch (err) {
    console.error(err);
    if (!navigator.onLine) throw problem("offline");
    throw problem(navigator.brave && /push service/i.test(err.message) ? "pushBrave" : "pushFailed");
  }
  await api("/api/push/subscribe", sub.toJSON());
}

/** On sign-out, so this phone doesn't keep getting that person's reminders. */
export async function turnOffPush(api) {
  if (!supported()) return;
  const reg = await navigator.serviceWorker.getRegistration();
  const sub = await reg?.pushManager.getSubscription();
  if (!sub) return;
  await api("/api/push/unsubscribe", { endpoint: sub.endpoint }, 3_000).catch(() => {}); // don't hold up signing out on a bad line
  await sub.unsubscribe(); // enough on its own: the push service then tells the server the phone is gone
}
