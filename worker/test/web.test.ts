// The app's own files in ../web: the parts that can be checked without a phone.
import { describe, expect, it, vi } from "vitest";
import * as lib from "../../web/lib.js";
import { STRINGS } from "../../web/strings.js";
import { istToUnix } from "../src/util/time";

// Loaded by a computed name so the Workers-only tsconfig doesn't need Node's types.
const { existsSync, readFileSync } = (await import(/* @vite-ignore */ "node:" + "fs")) as any;
const { runInNewContext } = (await import(/* @vite-ignore */ "node:" + "vm")) as any;

const web = (name: string) => new URL(`../../web/${name}`, (import.meta as any).url);
const read = (name: string): string => readFileSync(web(name), "utf8");
const at = (ist: string) => istToUnix(ist)!;

describe("web/lib.js", () => {
  it("cleans a pasted token, and refuses what can't be one", () => {
    const token = "Ab3_".repeat(8);
    for (const pasted of [token, `  ${token}\n`, `"${token}"`, `“${token}”`, `${token.slice(0, 9)}\n${token.slice(9)}`]) expect(lib.cleanToken(pasted)).toBe(token);
    for (const bad of ["", "short", "https://example.com/aaaaaaaaaaaa", "அ".repeat(32)]) expect(lib.cleanToken(bad)).toBeNull();
  });

  it("knows an iPhone and an iPad, which calls itself a Mac", () => {
    expect(lib.isIphone({ userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X)" })).toBe(true);
    expect(lib.isIphone({ userAgent: "Macintosh", platform: "MacIntel", maxTouchPoints: 5 })).toBe(true);
    expect(lib.isIphone({ userAgent: "Macintosh", platform: "MacIntel", maxTouchPoints: 0 })).toBe(false);
    expect(lib.isIphone({ userAgent: "Mozilla/5.0 (Linux; Android 16)" })).toBe(false);
  });

  it("splits what was typed into items", () => {
    expect(lib.splitItems(" milk, eggs ,,\nபால்")).toEqual(["milk", "eggs", "பால்"]);
  });

  it("shows times in IST, whatever the phone's time zone", () => {
    expect(["2026-12-19 00:05", "2026-12-19 12:00", "2026-12-19 18:30"].map((s) => lib.clock(at(s)))).toEqual(["12:05 AM", "12:00 PM", "6:30 PM"]);
  });

  it("names days from IST midnight to midnight", () => {
    const now = at("2026-12-31 23:50");
    const label = (s: string) => lib.dayLabel(at(s), now, STRINGS.en, "en");
    expect(label("2026-12-31 00:01")).toBe("Today");
    expect(label("2027-01-01 00:01")).toBe("Tomorrow");
    expect(label("2026-12-30 12:00")).toBe("Yesterday");
    expect(label("2026-12-25 12:00")).toMatch(/^Fri,? 25 Dec$/);
    expect(label("2027-01-04 12:00")).toMatch(/2027/);
  });

  it("describes repeats", () => {
    expect(lib.repeatLabel({ unit: "day", every: 1 }, STRINGS.en)).toBe("Every day");
    expect(lib.repeatLabel({ unit: "week", every: 2 }, STRINGS.tanglish)).toBe("2 vaarathuku oru thadava");
  });
});

describe("web/strings.js", () => {
  // Every key, and the {placeholders} in its text, so a translation can't miss a name.
  const shape = (o: any): any =>
    typeof o === "string" ? (o.match(/\{\w+\}/g) ?? []).sort().join() : Array.isArray(o) ? o.length : Object.fromEntries(Object.entries(o).map(([k, v]) => [k, shape(v)]));

  it("has every text in English, Tanglish and Tamil", () => {
    expect(shape(STRINGS.tanglish)).toEqual(shape(STRINGS.en));
    expect(shape(STRINGS.ta)).toEqual(shape(STRINGS.en));
  });

  it("has every text the screens ask for", () => {
    const used = [...read("index.html").matchAll(/data-t="(\w+)"/g), ...read("app.js").matchAll(/\bt\.(\w+)/g), ...read("push.js").matchAll(/problem\((?:navigator\.brave \? )?"(\w+)"/g)].map((m) => m[1]);
    expect(used.length).toBeGreaterThan(50);
    for (const key of used) expect(STRINGS.en, key).toHaveProperty(key);
  });
});

describe("the installable app", () => {
  const manifest = JSON.parse(read("manifest.webmanifest"));

  it("has icons of the sizes it claims", () => {
    for (const i of manifest.icons.filter((i: any) => i.type === "image/png")) {
      const png = readFileSync(web(i.src.slice(1)));
      expect(`${png.readUInt32BE(16)}x${png.readUInt32BE(20)}`).toBe(i.sizes);
    }
    expect(manifest.icons.some((i: any) => i.purpose === "maskable")).toBe(true);
    expect(existsSync(web("icons/apple-touch-icon.png"))).toBe(true);
  });

  it("finds every element that app.js looks up", () => {
    const html = read("index.html");
    const ids = [...read("app.js").matchAll(/\$\("([\w-]+)"\)/g)].map((m) => m[1]);
    for (const id of new Set(ids)) expect(html, id).toContain(`id="${id}"`);
  });
});

describe("web/sw.js", () => {
  function load(fetchFn = vi.fn()) {
    const on: Record<string, (e: any) => void> = {};
    const store = new Map<string, any>();
    const cache = { addAll: async (rs: any[]) => rs.forEach((r) => store.set(r.url, `saved ${r.url}`)), put: async (k: string, v: any) => store.set(k, v), match: async (k: string) => store.get(k) };
    const windows: any[] = [];
    const self = {
      location: { origin: "https://app.test" },
      addEventListener: (n: string, f: any) => (on[n] = f),
      skipWaiting: async () => {},
      clients: { claim: async () => {}, matchAll: async () => windows, openWindow: vi.fn(async () => {}) },
      registration: { showNotification: vi.fn(async () => {}) },
    };
    const context = {
      self, URL, fetch: fetchFn, setTimeout: (f: () => void) => setTimeout(f, 20),
      caches: { open: async () => cache, keys: async () => ["shell-0", "shell-1"], delete: vi.fn(async () => true) },
      Request: class { constructor(public url: string) {} },
    };
    runInNewContext(read("sw.js"), context);
    const fire = async (name: string, e: any = {}) => {
      const waits: Promise<unknown>[] = [];
      let answer: Promise<any> | undefined;
      on[name]({ ...e, waitUntil: (p: any) => waits.push(p), respondWith: (p: any) => (answer = p) });
      await Promise.all(waits);
      return answer;
    };
    const get = (url: string, mode = "cors", method = "GET") => fire("fetch", { request: { url, mode, method } });
    return { fire, get, store, self, windows, context };
  }
  const res = (body: string, ok = true) => ({ ok, body, clone: () => ({ ok, body }) });

  it("saves every file the app needs, and they all exist", async () => {
    const { fire, store } = load();
    await fire("install");
    const saved = [...store.keys()];
    for (const path of saved) expect(existsSync(web(path === "/" ? "index.html" : path.slice(1))), path).toBe(true);
    const needed = [...read("index.html").matchAll(/(?:src|href)="(\/[^"]+\.(?:js|css|webmanifest))"/g), ...read("app.js").matchAll(/from "\.(\/[^"]+)"/g), ...read("push.js").matchAll(/from "\.(\/[^"]+)"/g)].map((m) => m[1]);
    expect(needed.length).toBeGreaterThan(5);
    for (const n of needed) expect(saved).toContain(n);
  });

  it("opens the newest app, and the saved one without internet, on a slow line or when the site is broken", async () => {
    const fetchFn = vi.fn(async () => res("new"));
    const { get, fire, store, context } = load(fetchFn);
    await fire("install");
    expect(await get("https://app.test/app.js")).toMatchObject({ body: "new" });
    expect(store.get("/app.js")).toMatchObject({ body: "new" });
    context.fetch = vi.fn(async () => Promise.reject(new Error("offline")));
    expect(await get("https://app.test/?x=1", "navigate")).toBe("saved /");
    context.fetch = vi.fn(async () => res("error page", false)) as any;
    expect(await get("https://app.test/lib.js")).toBe("saved /lib.js");
    context.fetch = vi.fn(() => new Promise((done) => setTimeout(() => done(res("late")), 100))) as any;
    expect(await get("https://app.test/push.js")).toBe("saved /push.js");
  });

  it("never touches the API", async () => {
    const { get, context } = load();
    expect(await get("https://other.test/app.js")).toBeUndefined();
    expect(await get("https://app.test/api/history")).toBeUndefined();
    expect(await get("https://app.test/health", "navigate")).toBeUndefined(); // or it would be saved as the app
    expect(await get("https://app.test/", "navigate", "POST")).toBeUndefined();
    expect(context.fetch).not.toHaveBeenCalled();
  });

  it("shows what the Worker sends, and still something for an empty push", async () => {
    const { fire, self, windows } = load();
    const win = { postMessage: vi.fn(), focus: vi.fn() };
    windows.push(win);
    const push = (text: string) => fire("push", { data: { json: () => JSON.parse(text), text: () => text } });
    await push('{"title":"Pay EB bill","body":"6:00 PM","tag":"reminder-7"}');
    expect(self.registration.showNotification).toHaveBeenLastCalledWith("Pay EB bill", expect.objectContaining({ body: "6:00 PM", tag: "reminder-7" }));
    expect(win.postMessage).toHaveBeenCalledWith("reminder");
    await push("5");
    expect(self.registration.showNotification).toHaveBeenLastCalledWith("5", expect.anything());
    await push("plain");
    expect(self.registration.showNotification).toHaveBeenLastCalledWith("plain", expect.anything());
    await fire("push", { data: null });
    expect(self.registration.showNotification).toHaveBeenLastCalledWith("Reminder", expect.anything());
  });

  it("opens the app from a notification, or brings it forward", async () => {
    const { fire, self, windows } = load();
    const tap = () => fire("notificationclick", { notification: { close: vi.fn() } });
    await tap();
    expect(self.clients.openWindow).toHaveBeenCalledWith("/");
    const win = { focus: vi.fn() };
    windows.push(win);
    await tap();
    expect(win.focus).toHaveBeenCalled();
    expect(self.clients.openWindow).toHaveBeenCalledTimes(1);
  });
});
