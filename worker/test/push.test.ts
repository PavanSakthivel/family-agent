import { describe, expect, it, vi } from "vitest";
import { testPage } from "../src/push/test-page";
import { encryptPayload, fromBase64Url, isPushEndpoint, isValidSubscription, parseVapidKey, sendPush, toBase64Url, vapidHeader, vapidPublicKey } from "../src/push/webpush";

// The worked example in RFC 8291, section 5 and appendix A.
const RFC = {
  text: "When I grow up, I want to be a watermelon",
  serverPrivate: "yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw",
  serverPublic: "BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8",
  p256dh: "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4",
  auth: "BTBZMqHH6r4Tts7J_aSIgg",
  salt: "DGv6ra1nlYgDCS1FRnbzlw",
  body: "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN",
};
const pub = fromBase64Url(RFC.serverPublic);
const key = { x: toBase64Url(pub.slice(1, 33)), y: toBase64Url(pub.slice(33)), d: RFC.serverPrivate };
const sub = { endpoint: "https://fcm.googleapis.com/fcm/send/abc", p256dh: RFC.p256dh, auth: RFC.auth };
const vapid = { key, subject: "https://example.com", get headers() { return new Map<string, Promise<string>>(); } };

describe("web push", () => {
  it("encrypts exactly like the example in the standard", async () => {
    const ecdh = { name: "ECDH", namedCurve: "P-256" };
    const jwk = { kty: "EC", crv: "P-256", x: key.x, y: key.y };
    const keys = {
      privateKey: await crypto.subtle.importKey("jwk", { ...jwk, d: key.d }, ecdh, true, ["deriveBits"]),
      publicKey: await crypto.subtle.importKey("jwk", jwk, ecdh, true, []),
    } as CryptoKeyPair;
    expect(toBase64Url(await encryptPayload(RFC.text, sub, { salt: fromBase64Url(RFC.salt), keys }))).toBe(RFC.body);
  });

  it("never encrypts the same text the same way twice", async () => {
    expect(await encryptPayload("x", sub)).not.toEqual(await encryptPayload("x", sub));
  });

  it("signs a token the push service can check with the public key", async () => {
    const header = await vapidHeader(sub.endpoint, key, vapid.subject, 1000);
    const [, t, k] = /^vapid t=([^,]+), k=(.+)$/.exec(header)!;
    expect(k).toBe(RFC.serverPublic);
    expect(vapidPublicKey(key)).toBe(k);
    const [head, claims, sig] = t.split(".");
    expect(JSON.parse(new TextDecoder().decode(fromBase64Url(claims)))).toEqual({ aud: "https://fcm.googleapis.com", exp: 1000 + 43200, sub: vapid.subject });
    const verify = await crypto.subtle.importKey("raw", fromBase64Url(k), { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
    expect(await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, verify, fromBase64Url(sig), new TextEncoder().encode(`${head}.${claims}`))).toBe(true);
  });

  it("only accepts real push services", () => {
    for (const ok of [sub.endpoint, "https://updates.push.services.mozilla.com/wpush/v2/x", "https://web.push.apple.com/x", "https://sg2p.notify.windows.com/w/?token=x"]) expect(isPushEndpoint(ok), ok).toBe(true);
    for (const bad of ["http://fcm.googleapis.com/x", "https://evil.com/fcm.googleapis.com", "https://fcm.googleapis.com.evil.com/x", "https://evilpush.apple.com.co", "https://notpush.apple.com/x", "https://fcm.googleapis.com:8443/x", "https://a@fcm.googleapis.com/x", "https://:pass@fcm.googleapis.com/x", "https://localhost/x", "", null, 5]) {
      expect(isPushEndpoint(bad), String(bad)).toBe(false);
    }
    expect(isValidSubscription(sub)).toBe(true);
    for (const bad of [{ ...sub, auth: "abc" }, { ...sub, p256dh: RFC.auth }, { ...sub, auth: undefined as any }, { ...sub, p256dh: "!!" }]) expect(isValidSubscription(bad)).toBe(false);
  });

  it("reads the stored key, and refuses a broken one", () => {
    expect(parseVapidKey(JSON.stringify({ kty: "EC", crv: "P-256", ...key }))).toEqual(key);
    for (const bad of [undefined, "", "abc", "{}", "null", JSON.stringify({ ...key, d: "AA" })]) expect(parseVapidKey(bad)).toBeNull();
  });

  it("signs once per push service in a run, because the free plan allows only 10 ms of processor time", async () => {
    const signed = vi.spyOn(crypto.subtle, "sign");
    const run = { ...vapid, headers: new Map<string, Promise<string>>() };
    const sent: string[] = [];
    const fetched = (async (_u: string, init: any) => { sent.push(init.headers.Authorization); return new Response("", { status: 201 }); }) as unknown as typeof fetch;
    const apple = { ...sub, endpoint: "https://web.push.apple.com/x" };
    await Promise.all([sub, { ...sub, endpoint: `${sub.endpoint}2` }, apple, apple].map((s) => sendPush(s, "hi", run, 1000, fetched)));
    expect(signed.mock.calls.filter(([a]) => (a as any).name === "ECDSA")).toHaveLength(2);
    expect(new Set(sent).size).toBe(2);
    signed.mockRestore();
  });

  it("encrypts once even when it tries twice, and lets go of the answer it doesn't read", async () => {
    const made = vi.spyOn(crypto.subtle, "generateKey");
    const bodies: unknown[] = [];
    const cancel = vi.fn();
    const f = (async (_u: string, init: RequestInit) => {
      bodies.push(init.body);
      return bodies.length === 1 ? new Response("", { status: 503 }) : new Response(new ReadableStream({ cancel }), { status: 201 });
    }) as unknown as typeof fetch;
    expect(await sendPush(sub, "hi", vapid, 1000, f)).toEqual({ ok: true });
    expect(made).toHaveBeenCalledTimes(1);
    expect(bodies[1]).toEqual(bodies[0]);
    expect(cancel).toHaveBeenCalledTimes(1);
    made.mockRestore();
    // 65 bytes, but not a real key: an error to record, not a crash.
    const broken = { ...sub, p256dh: toBase64Url(new Uint8Array(65).fill(4)) };
    expect(await sendPush(broken, "hi", vapid, 1000, f)).toMatchObject({ ok: false, expired: false });
  });

  it("retries a hiccup once, reports an expired device, and doesn't retry a refusal", async () => {
    const reply = (...statuses: number[]) => {
      const f = vi.fn(async () => new Response("why", { status: statuses.shift() ?? 500 }));
      return { f: f as unknown as typeof fetch, calls: f.mock.calls as unknown as [string, RequestInit][] };
    };
    const send = (f: typeof fetch) => sendPush(sub, "hi", vapid, 1000, f);
    const fine = reply(201);
    expect(await send(fine.f)).toEqual({ ok: true });
    expect(fine.calls[0][0]).toBe(sub.endpoint);
    expect(fine.calls[0][1].headers).toMatchObject({ "Content-Encoding": "aes128gcm", TTL: "86400", Urgency: "high" });
    const hiccup = reply(503, 201);
    expect(await send(hiccup.f)).toEqual({ ok: true });
    for (const s of [404, 410]) expect(await send(reply(s).f)).toMatchObject({ ok: false, expired: true });
    const refused = reply(403, 201);
    expect(await send(refused.f)).toEqual({ ok: false, expired: false, error: "HTTP 403: why" });
    expect(refused.calls).toHaveLength(1);
    const down = vi.fn(async () => { throw new TypeError("network"); });
    expect(await send(down as unknown as typeof fetch)).toEqual({ ok: false, expired: false, error: "network" });
    expect(down).toHaveBeenCalledTimes(2);
  });
});

describe("notification test page", () => {
  it("shows a plain-text push as it is, and a clear error when the answer isn't JSON", async () => {
    const on: Record<string, (e: any) => void> = {};
    const shown: unknown[] = [];
    const self = { addEventListener: (n: string, f: (e: any) => void) => (on[n] = f), registration: { showNotification: (...a: unknown[]) => shown.push(a[0]) } };
    new Function("self", await testPage("/push-test-sw.js")!.text())(self);
    const push = (data: string | null) => on.push({ data: data === null ? null : { json: () => JSON.parse(data), text: () => data }, waitUntil() {} });
    for (const d of ["hello from DevTools", '{"title":"drink water","body":"8:00 PM"}', null, "5"]) push(d);
    expect(shown).toEqual(["hello from DevTools", "drink water", "Reminder", "5"]);

    const els: Record<string, any> = {};
    const doc = { getElementById: (id: string) => (els[id] ??= { value: "x", disabled: false }) };
    const broken = async () => ({ status: 502, ok: false, json: async () => JSON.parse("<html>") });
    new Function("document", "localStorage", "fetch", await testPage("/push-test.js")!.text())(doc, { getItem: () => "t", setItem() {} }, broken);
    doc.getElementById("msg");
    await els.chat.onsubmit({ preventDefault() {} });
    expect(els.reply.textContent).toBe("HTTP 502");
  });

  it("sends a message once, however often Send is tapped while it waits", async () => {
    const els: Record<string, any> = {};
    const doc = { getElementById: (id: string) => (els[id] ??= { value: "", disabled: false }) };
    const waiting: ((r: unknown) => void)[] = [];
    const fetched = vi.fn(() => new Promise((done) => waiting.push(done)));
    const js = await testPage("/push-test.js")!.text();
    new Function("document", "localStorage", "fetch", js)(doc, { getItem: () => "t", setItem() {} }, fetched);
    const tap = () => els.chat.onsubmit({ preventDefault() {} });
    doc.getElementById("msg").value = "remind me";
    const first = tap();
    await tap();
    expect(fetched).toHaveBeenCalledTimes(1);
    expect(els.send.disabled).toBe(true);
    waiting[0]({ status: 200, ok: true, json: async () => ({ reply: "Done" }) });
    await first;
    expect([els.reply.textContent, els.msg.value, els.send.disabled]).toEqual(["Done", "", false]);

    els.msg.value = "again";
    const second = tap();
    waiting[1]({ status: 401 });
    await second;
    expect(els.reply.textContent).toContain("not known");
    expect([els.msg.value, els.send.disabled]).toEqual(["again", false]); // can be tried again
    expect((await testPage("/push-test")!.text())).toContain('<button id="send">');
  });
});
