// Web push with nothing but WebCrypto: payload encryption (RFC 8291, aes128gcm) and VAPID signing (RFC 8292).
// The push service (Google, Apple, Mozilla, Microsoft) only ever sees encrypted text.

export interface Subscription {
  endpoint: string;
  p256dh: string;
  auth: string;
}

/** The VAPID key pair as a JWK: {"kty":"EC","crv":"P-256","x","y","d"}. Stored as the secret VAPID_KEY. */
export interface VapidKey {
  x: string;
  y: string;
  d: string;
}

type Bytes = Uint8Array<ArrayBuffer>;

const utf8 = (s: string): Bytes => new TextEncoder().encode(s) as Bytes;

export function toBase64Url(b: Uint8Array): string {
  return btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function fromBase64Url(s: string): Bytes {
  const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0)) as Bytes;
}

function concat(...parts: Uint8Array[]): Bytes {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)) as Bytes;
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

async function hmac(key: Uint8Array, data: Uint8Array): Promise<Bytes> {
  const k = await crypto.subtle.importKey("raw", key as Bytes, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", k, data as Bytes)) as Bytes;
}

/** The public half as browsers want it (applicationServerKey): 65 bytes, 0x04 then x then y. */
export function vapidPublicKey(key: VapidKey): string {
  return toBase64Url(concat(new Uint8Array([4]), fromBase64Url(key.x), fromBase64Url(key.y)));
}

export function parseVapidKey(secret: string | undefined): VapidKey | null {
  try {
    const k = JSON.parse(secret ?? "") as Partial<VapidKey>;
    const ok = [k.x, k.y, k.d].every((v) => typeof v === "string" && fromBase64Url(v).length === 32);
    return ok ? { x: k.x!, y: k.y!, d: k.d! } : null;
  } catch {
    return null;
  }
}

export async function vapidHeader(endpoint: string, key: VapidKey, subject: string, now: number): Promise<string> {
  const part = (o: unknown) => toBase64Url(utf8(JSON.stringify(o)));
  // At most 24 hours is allowed; 12 leaves room for clock differences.
  const unsigned = `${part({ typ: "JWT", alg: "ES256" })}.${part({ aud: new URL(endpoint).origin, exp: now + 12 * 3600, sub: subject })}`;
  const signer = await crypto.subtle.importKey(
    "jwk",
    { kty: "EC", crv: "P-256", x: key.x, y: key.y, d: key.d },
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, signer, utf8(unsigned));
  return `vapid t=${unsigned}.${toBase64Url(new Uint8Array(sig))}, k=${vapidPublicKey(key)}`;
}

/** Encrypts one message for one browser. `fixed` is only for checking against the RFC's example. */
export async function encryptPayload(
  payload: string,
  sub: Pick<Subscription, "p256dh" | "auth">,
  fixed?: { salt: Uint8Array; keys: CryptoKeyPair },
): Promise<Bytes> {
  const ecdh = { name: "ECDH", namedCurve: "P-256" };
  const salt = fixed?.salt ?? crypto.getRandomValues(new Uint8Array(16));
  const mine = fixed?.keys ?? ((await crypto.subtle.generateKey(ecdh, true, ["deriveBits"])) as CryptoKeyPair);
  const theirPublic = fromBase64Url(sub.p256dh);
  const theirs = await crypto.subtle.importKey("raw", theirPublic, ecdh, false, []);
  const myPublic = new Uint8Array((await crypto.subtle.exportKey("raw", mine.publicKey)) as ArrayBuffer);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: theirs } as any, mine.privateKey, 256));

  const one = new Uint8Array([1]);
  const ikm = await hmac(await hmac(fromBase64Url(sub.auth), shared), concat(utf8("WebPush: info\0"), theirPublic, myPublic, one));
  const prk = await hmac(salt, ikm);
  const cek = (await hmac(prk, concat(utf8("Content-Encoding: aes128gcm\0"), one))).slice(0, 16);
  const nonce = (await hmac(prk, concat(utf8("Content-Encoding: nonce\0"), one))).slice(0, 12);

  const aes = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["encrypt"]);
  const body = await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce }, aes, concat(utf8(payload), new Uint8Array([2])));
  const recordSize = new Uint8Array([0, 0, 16, 0]); // 4096
  return concat(salt, recordSize, new Uint8Array([myPublic.length]), myPublic, new Uint8Array(body));
}

const PUSH_HOSTS = ["fcm.googleapis.com", "push.services.mozilla.com", "push.apple.com", "notify.windows.com"];

/** Only real push services, so nobody can make the Worker send requests to an address of their choice. */
export function isPushEndpoint(endpoint: unknown): endpoint is string {
  if (typeof endpoint !== "string" || endpoint.length > 1000) return false;
  try {
    const u = new URL(endpoint);
    return u.protocol === "https:" && u.port === "" && !u.username && !u.password && PUSH_HOSTS.some((h) => u.hostname === h || u.hostname.endsWith(`.${h}`));
  } catch {
    return false;
  }
}

export function isValidSubscription(s: Subscription): boolean {
  try {
    const key = fromBase64Url(s.p256dh);
    return isPushEndpoint(s.endpoint) && key.length === 65 && key[0] === 4 && fromBase64Url(s.auth).length === 16;
  } catch {
    return false;
  }
}

export interface Vapid {
  key: VapidKey;
  subject: string;
  /** Signed headers by push service, shared by one run's sends: signing is the slowest part, and one covers them all. */
  headers: Map<string, Promise<string>>;
}

function signedHeader(endpoint: string, vapid: Vapid, now: number): Promise<string> {
  const origin = new URL(endpoint).origin;
  let header = vapid.headers.get(origin);
  if (!header) vapid.headers.set(origin, (header = vapidHeader(endpoint, vapid.key, vapid.subject, now)));
  return header;
}

export type SendResult = { ok: true } | { ok: false; expired: boolean; error: string };

/** Sends one notification. Tries a second time when the push service has a hiccup; the notification's tag stops a double. */
export async function sendPush(
  sub: Subscription,
  payload: string,
  vapid: Vapid,
  now: number,
  fetchFn: typeof fetch = (...a) => fetch(...a),
): Promise<SendResult> {
  let error = "";
  let body: Bytes | undefined;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      body ??= await encryptPayload(payload, sub); // the slow part, so a second try reuses it
      const res = await fetchFn(sub.endpoint, {
        method: "POST",
        headers: {
          Authorization: await signedHeader(sub.endpoint, vapid, now),
          "Content-Encoding": "aes128gcm",
          "Content-Type": "application/octet-stream",
          TTL: "86400", // a phone that is off gets it when it is back, for up to a day
          Urgency: "high", // wakes a sleeping phone
        },
        body,
        signal: AbortSignal.timeout(10_000),
      });
      if (res.ok) {
        await res.body?.cancel().catch(() => {}); // not read, so free the connection
        return { ok: true };
      }
      error = `HTTP ${res.status}: ${(await res.text()).slice(0, 150)}`;
      if (res.status === 404 || res.status === 410) return { ok: false, expired: true, error };
      if (res.status !== 429 && res.status < 500) break;
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
    }
  }
  return { ok: false, expired: false, error };
}
