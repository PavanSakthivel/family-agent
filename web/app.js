import { cleanToken, clock, dayLabel, fill, inParts, isIphone, istDay, readMe, repeatLabel, splitItems } from "./lib.js";
import { pushState, refreshPush, turnOffPush, turnOnPush } from "./push.js";
import { STRINGS } from "./strings.js";

const $ = (id) => document.getElementById(id);
const CHAT_TIMEOUT_MS = 90_000; // a hard question can go through several models
const TIMEOUT_MS = 15_000;
const now = () => Math.floor(Date.now() / 1000);

let token = localStorage.getItem("token");
let me = readMe(localStorage.getItem("me"));
let lang = localStorage.getItem("lang") ?? (navigator.language.startsWith("ta") ? "ta" : "en");
let t = STRINGS[lang] ?? STRINGS.en;
let tab = "chat";
let sending = false;
let installPrompt = null;

/** Makes an element. Text always goes in as text, never as HTML. */
function el(tag, props = {}, ...children) {
  const e = Object.assign(document.createElement(tag), props);
  e.append(...children);
  return e;
}

// ---- server

/** GET, or POST when there is a body. Throws an error whose `show` is the name of the text for the person. */
async function api(path, body, timeout = TIMEOUT_MS) {
  const usedToken = token;
  let res;
  try {
    res = await fetch(path, {
      method: body === undefined ? "GET" : "POST",
      headers: { Authorization: `Bearer ${usedToken}`, ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
      body: body === undefined ? undefined : JSON.stringify(body),
      cache: "no-store",
      signal: AbortSignal.timeout(timeout),
    });
  } catch (err) {
    throw Object.assign(new Error(`${path}: ${err.message}`), { show: navigator.onLine ? "failed" : "offline", noAnswer: true });
  }
  const data = await res.json().catch(() => null);
  if (res.status === 401) {
    if (me && usedToken === token) forget("signedOut");
    throw Object.assign(new Error("401"), { show: "badToken" });
  }
  if (!res.ok && !data?.reply) throw Object.assign(new Error(`${path}: HTTP ${res.status}`), { status: res.status, show: "failed", noAnswer: !data });
  return data;
}

// ---- language

function useLanguage(next) {
  lang = next;
  t = STRINGS[lang];
  localStorage.setItem("lang", lang);
  applyTexts();
}

function applyTexts() {
  document.documentElement.lang = lang === "ta" ? "ta" : lang === "tanglish" ? "ta-Latn" : "en";
  for (const e of document.querySelectorAll("[data-t]")) e.textContent = t[e.dataset.t];
  $("lang").value = lang;
  $("message").placeholder = t.write;
  $("message").setAttribute("aria-label", t.write);
  $("send").setAttribute("aria-label", t.send);
  $("open-settings").setAttribute("aria-label", t.settings);
  $("examples").replaceChildren(
    ...t.examples.map((text) =>
      el("button", {
        type: "button",
        textContent: text,
        onclick: () => {
          $("message").value = text;
          growMessage();
          $("message").focus();
        },
      }),
    ),
  );
}

// ---- first run: install, sign in, notifications

const standalone = () => navigator.standalone === true || matchMedia("(display-mode: standalone)").matches;

function showSetup(step, error = "") {
  $("app").hidden = true;
  $("setup").hidden = false;
  for (const s of ["install", "login", "push"]) $(`step-${s}`).hidden = s !== step;
  $("login-error").textContent = error;
  $("push-error").textContent = "";
}

$("skip-install").onclick = () => showSetup("login");

$("step-login").onsubmit = async (e) => {
  e.preventDefault();
  const clean = cleanToken($("token").value);
  if (!clean) return void ($("login-error").textContent = t.badToken);
  const button = $("sign-in");
  button.disabled = true;
  button.textContent = t.signingIn;
  $("login-error").textContent = "";
  token = clean;
  try {
    me = await api("/api/me");
    localStorage.setItem("token", token);
    localStorage.setItem("me", JSON.stringify(me));
    $("token").value = "";
    if (!localStorage.getItem("lang") && me.lang === "ta") useLanguage("ta");
    if ((await pushState()) === "off") showSetup("push");
    else openApp();
  } catch (err) {
    token = null;
    $("login-error").textContent = t[err.show ?? "failed"];
  } finally {
    button.disabled = false;
    button.textContent = t.signIn;
  }
};

/** Runs from a tap. `say` shows what went wrong. */
async function askForPush(button, say) {
  button.disabled = true;
  say("");
  try {
    await turnOnPush(api);
    return true;
  } catch (err) {
    console.error(err);
    say(t[err.show ?? "pushFailed"]);
    return false;
  } finally {
    button.disabled = false;
  }
}

$("push-on").onclick = async () => {
  if (await askForPush($("push-on"), (text) => ($("push-error").textContent = text))) openApp();
};
$("push-later").onclick = () => openApp();

/** Back to the sign-in screen, with nothing of this person left on the phone. */
function forget(reason) {
  token = me = null;
  localStorage.removeItem("token");
  localStorage.removeItem("me");
  $("settings").close();
  $("confirm").close();
  $("messages").replaceChildren();
  lastDay = "";
  $("reminders").replaceChildren();
  for (const s of document.querySelectorAll("[data-list]")) s.replaceChildren();
  $("message").value = "";
  showSetup("login", reason ? t[reason] : "");
}

// ---- tabs

const LOAD = { chat: loadChat, lists: loadLists, reminders: loadReminders };

function openApp() {
  $("setup").hidden = true;
  $("app").hidden = false;
  $("open-settings").textContent = [...me.name][0].toUpperCase();
  showTab("chat");
  refreshPush(api).catch((err) => console.error("push refresh failed:", err));
}

function showTab(name) {
  tab = name;
  $("title").textContent = t[name];
  for (const n of Object.keys(LOAD)) $(`tab-${n}`).hidden = n !== name;
  for (const b of document.querySelectorAll("[data-tab]")) {
    if (b.dataset.tab === name) b.setAttribute("aria-current", "page");
    else b.removeAttribute("aria-current");
  }
  $("composer").hidden = name !== "chat";
  reload();
}

/** Loads what is on screen again: someone else in the family may have changed it. */
async function reload() {
  if (!me) return;
  const box = $(`tab-${tab}`).querySelector(".error");
  const loading = tab;
  try {
    await LOAD[tab]();
    if (box) box.textContent = "";
  } catch (err) {
    console.error(err);
    if (!me) return;
    if (box) box.textContent = t[err.show ?? "failed"];
    else if (loading === "chat" && !$("messages").children.length) addMessage("note", t[err.show ?? "failed"]);
  }
}

for (const b of document.querySelectorAll("[data-tab]")) b.onclick = () => showTab(b.dataset.tab);
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") reload();
});

// ---- chat

let lastDay = ""; // the day of the newest heading

function dayHeading(at) {
  const day = istDay(at);
  if (day === lastDay) return [];
  lastDay = day;
  return [el("h2", { textContent: dayLabel(at, now(), t, lang) })];
}

function scrollToEnd() {
  const box = $("tab-chat");
  box.scrollTop = $("messages").children.length ? box.scrollHeight : 0;
}

function addMessage(kind, text) {
  $("chat-empty").hidden = true;
  const m = el("p", { className: kind, textContent: text });
  $("messages").append(m);
  scrollToEnd();
  return m;
}

async function loadChat() {
  if (sending) return;
  const { messages } = await api("/api/history");
  if (sending) return; // a message was sent while this was loading; it isn't in the answer
  lastDay = "";
  const nodes = [];
  for (const m of messages) {
    nodes.push(...dayHeading(m.at), el("p", { className: m.role === "user" ? "me" : "agent", textContent: m.text }));
  }
  $("messages").replaceChildren(...nodes);
  $("chat-empty").hidden = nodes.length > 0;
  scrollToEnd();
}

function growMessage() {
  const box = $("message");
  box.style.height = "auto";
  box.style.height = `${box.scrollHeight}px`;
}
$("message").oninput = growMessage;

$("message").onkeydown = (e) => {
  if (e.key !== "Enter" || e.shiftKey || e.isComposing) return;
  e.preventDefault();
  $("composer").requestSubmit();
};

$("composer").onsubmit = async (e) => {
  e.preventDefault();
  const message = $("message").value.trim();
  if (!message || sending) return;
  sending = true; // a second tap would send it twice
  $("send").disabled = true;
  $("message").value = "";
  growMessage();
  for (const n of document.querySelectorAll("#messages .note")) n.remove();
  $("messages").append(...dayHeading(now()));
  const mine = addMessage("me", message);
  const wait = addMessage("agent thinking", "");
  wait.append(el("span", { className: "sr", textContent: t.thinking }), el("i"), el("i"), el("i"));
  try {
    const { reply } = await api("/api/chat", { message, source: "pwa" }, CHAT_TIMEOUT_MS);
    wait.remove();
    addMessage("agent", reply);
  } catch (err) {
    console.error(err);
    if (!me) return; // signed out meanwhile
    wait.remove();
    mine.classList.add("failed");
    // Without an answer it may still have been saved, so don't invite a double.
    const unsure = err.noAnswer && err.show !== "offline";
    addMessage("note", unsure ? t.maybeSent : `${t.notSent} ${t[err.show ?? "failed"]}`);
    if (!unsure && !$("message").value) $("message").value = message;
    growMessage();
  } finally {
    sending = false;
    $("send").disabled = false;
  }
};

// ---- lists

async function loadLists() {
  const { lists } = await api("/api/lists");
  for (const section of document.querySelectorAll("[data-list]")) {
    const name = section.dataset.list;
    const draft = section.querySelector("input[type=text]")?.value ?? "";
    const items = lists[name];
    section.replaceChildren(
      el("h2", { textContent: t[name] }),
      items.length ? el("ul", {}, ...items.map(itemRow)) : el("p", { className: "empty", textContent: t.listEmpty }),
      addForm(name, draft),
    );
  }
}

function itemRow(item) {
  const box = el("input", { type: "checkbox" });
  box.onchange = async () => {
    const done = box.checked;
    box.disabled = true;
    try {
      await api(`/api/lists/items/${item.id}`, { done });
      $("tab-lists").querySelector(".error").textContent = "";
    } catch (err) {
      console.error(err);
      box.checked = !done;
      if (me) $("tab-lists").querySelector(".error").textContent = t[err.show ?? "failed"];
    } finally {
      box.disabled = false;
    }
  };
  // Stays on screen, struck through, until the list is opened again: a wrong tap can be undone.
  return el("li", {}, el("label", {}, box, el("span", { textContent: item.text })));
}

function addForm(list, draft) {
  const hint = list === "groceries" ? t.addGroceries : t.addChores;
  const input = el("input", { type: "text", placeholder: hint, value: draft, maxLength: 2000, enterKeyHint: "done", autocomplete: "off" });
  input.setAttribute("aria-label", hint);
  const button = el("button", { textContent: t.add });
  const said = el("p", { className: "said" });
  said.setAttribute("role", "status");
  const form = el("form", { className: "add" }, input, button, said);
  form.onsubmit = async (e) => {
    e.preventDefault();
    const items = splitItems(input.value);
    if (!items.length || button.disabled) return;
    button.disabled = true;
    said.textContent = "";
    try {
      const already = [];
      for (const part of inParts(items)) already.push(...(await api("/api/lists/items", { list, items: part })).already_on_list);
      input.value = "";
      await loadLists();
      const fresh = document.querySelector(`[data-list=${list}]`);
      fresh.querySelector("input[type=text]").focus(); // ready for the next one
      if (already.length) fresh.querySelector(".said").textContent = `${t.alreadyOn}: ${already.join(", ")}`;
    } catch (err) {
      console.error(err);
      said.textContent = t[err.show ?? "failed"];
      button.disabled = false;
    }
  };
  return form;
}

// ---- reminders

const PUSH_TEXT = { on: "pushIsOn", off: "pushOff", denied: "pushDenied", unsupported: "pushUnsupported" };

async function loadReminders() {
  const state = await pushState();
  $("push-bar").hidden = state === "on";
  $("push-bar-text").textContent = t[PUSH_TEXT[state]];
  $("push-bar-on").hidden = state !== "off";
  const { reminders, recent } = await api("/api/reminders");
  const days = new Map();
  for (const r of reminders) {
    const label = dayLabel(r.due_at, now(), t, lang);
    days.set(label, [...(days.get(label) ?? []), r]);
  }
  $("reminders").replaceChildren(
    ...(reminders.length
      ? [...days].map(([label, rows]) => el("section", {}, el("h2", { textContent: label }), el("ul", {}, ...rows.map(reminderRow))))
      : [el("p", { className: "empty", textContent: t.remindersEmpty })]),
    ...(recent.length ? [el("section", {}, el("h2", { textContent: t.recent }), el("ul", {}, ...recent.map(recentRow)))] : []),
  );
}

/** One that was set for someone else and is over: did it go out? */
function recentRow(r) {
  const ok = r.status === "sent";
  return el(
    "li",
    {},
    el("time", { textContent: clock(r.due_at), dateTime: new Date(r.due_at * 1000).toISOString() }),
    el(
      "div",
      {},
      el("p", { textContent: r.text }),
      el("p", { className: "about", textContent: `${fill(t.forWho, { name: r.for })}, ${dayLabel(r.due_at, now(), t, lang)}` }),
      el("p", { className: ok ? "about" : "error", textContent: ok ? t.wasSent : fill(t.notDelivered, { name: r.for }) }),
    ),
  );
}

function reminderRow(r) {
  const about = [
    r.for && fill(t.forWho, { name: r.for }),
    r.from && fill(t.fromWho, { name: r.from }),
    r.repeat && repeatLabel(r.repeat, t),
  ].filter(Boolean);
  const cancel = el("button", { type: "button", className: "quiet", textContent: t.cancel });
  cancel.setAttribute("aria-label", `${t.cancel}: ${r.text}`);
  cancel.onclick = async () => {
    if (!(await confirmCancel(fill(r.repeat ? t.cancelAskRepeat : t.cancelAsk, { text: r.text })))) return;
    cancel.disabled = true;
    const box = $("tab-reminders").querySelector(".error");
    try {
      await api(`/api/reminders/${r.id}/cancel`, {});
      await reload();
    } catch (err) {
      console.error(err);
      await reload();
      if (me) box.textContent = t[err.status === 404 ? "tooLate" : (err.show ?? "failed")];
    }
  };
  return el(
    "li",
    {},
    el("time", { textContent: clock(r.due_at), dateTime: new Date(r.due_at * 1000).toISOString() }),
    el("div", {}, el("p", { textContent: r.text }), ...(about.length ? [el("p", { className: "about", textContent: about.join(", ") })] : [])),
    cancel,
  );
}

function confirmCancel(text) {
  const d = $("confirm");
  $("confirm-text").textContent = text;
  d.returnValue = "";
  d.showModal();
  return new Promise((done) => d.addEventListener("close", () => done(d.returnValue === "yes"), { once: true }));
}

$("push-bar-on").onclick = async () => {
  const box = $("tab-reminders").querySelector(".error");
  if (await askForPush($("push-bar-on"), (text) => (box.textContent = text))) $("push-bar").hidden = true;
};

// ---- settings

async function showPushState() {
  const state = await pushState();
  $("push-state").textContent = t[PUSH_TEXT[state]];
  $("settings-push").hidden = state !== "off";
}

$("open-settings").onclick = async () => {
  $("who").textContent = me.name;
  $("install").hidden = !installPrompt;
  await showPushState();
  $("settings").showModal();
};
$("settings-push").onclick = async () => {
  if (await askForPush($("settings-push"), (text) => ($("push-state").textContent = text))) await showPushState();
};
$("lang").onchange = async () => {
  useLanguage($("lang").value);
  await showPushState();
  showTab(tab);
};
$("sign-out").onclick = async () => {
  $("sign-out").disabled = true;
  await turnOffPush(api).catch((err) => console.error("push sign-off failed:", err));
  $("sign-out").disabled = false;
  if (me) forget();
};
window.addEventListener("beforeinstallprompt", (e) => {
  e.preventDefault();
  installPrompt = e;
});
$("install").onclick = async () => {
  await installPrompt.prompt();
  installPrompt = null;
  $("install").hidden = true;
};

// ---- start

// An iPhone keyboard covers the page instead of shrinking it, so follow the part that is still visible.
const view = window.visualViewport;
function fitScreen() {
  document.documentElement.style.setProperty("--height", `${view.height}px`);
  document.body.classList.toggle("typing", view.height < window.screen.height * 0.7 && matchMedia("(pointer: coarse)").matches);
  window.scrollTo(0, 0);
  if (tab === "chat") scrollToEnd();
}
if (view) {
  view.addEventListener("resize", fitScreen);
  fitScreen();
}

if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("/sw.js").catch((err) => console.error("service worker failed:", err));
  navigator.serviceWorker.addEventListener("message", (e) => {
    if (e.data === "reminder" && tab === "reminders") reload();
  });
}

applyTexts();
if (token && !me) {
  // The login is there but who it belongs to isn't: ask, so nobody has to find their token again.
  me = await api("/api/me").catch(() => null);
  if (me) localStorage.setItem("me", JSON.stringify(me));
}
if (token && me) openApp();
else showSetup(isIphone(navigator) && !standalone() ? "install" : "login");
