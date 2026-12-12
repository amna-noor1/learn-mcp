// Better Auth puts a fresh ba_iat on every signed connection URL. The pick
// cookie is set only after the person submits the picker, and it is checked
// only on the continuation of that same attempt. A new connection ignores it.

export function oauthAttempt(value: string): string | null {
  const query = value.includes("?") ? value.slice(value.indexOf("?") + 1) : value;
  const attempt = new URLSearchParams(query).get("ba_iat") ?? "";
  return /^\d{10,16}$/.test(attempt) ? attempt : null;
}

export function validOauthQuery(value: string): boolean {
  if (value.length < 10 || value.length > 4000) return false;
  if (/[\r\n\\<>]/.test(value)) return false;
  return oauthAttempt(value) != null;
}

function cookieValue(cookieHeader: string, name: string): string | null {
  for (const part of cookieHeader.split(";")) {
    const eq = part.indexOf("=");
    if (eq === -1) continue;
    if (part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim();
  }
  return null;
}

export async function pickMac(secret: string, sessionId: string, attempt: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const mac = new Uint8Array(
    await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${sessionId}.${attempt}`)),
  );
  let binary = "";
  for (const byte of mac) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

// Set only after the person picks, and only for this connection's ba_iat.
export async function pickMatches(
  cookieHeader: string,
  secret: string,
  sessionId: string,
  attempt: string,
): Promise<boolean> {
  const raw = cookieValue(cookieHeader, "stockroom_pick");
  if (!raw) return false;
  const dot = raw.indexOf(".");
  if (dot < 1) return false;
  if (raw.slice(0, dot) !== attempt) return false;
  const expected = await pickMac(secret, sessionId, attempt);
  const actual = raw.slice(dot + 1);
  if (expected.length !== actual.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ actual.charCodeAt(i);
  return diff === 0;
}

export function pickCookie(baseUrl: string, attempt: string, mac: string): string {
  const secure = baseUrl.startsWith("https://") ? "; Secure" : "";
  return `stockroom_pick=${attempt}.${mac}; HttpOnly; SameSite=Lax; Path=/; Max-Age=600${secure}`;
}

// Same HMAC and encoding Better Auth uses for the session cookie, so a new
// blank session can be selected without touching the session that already
// has a company.
export async function signedSessionCookie(
  name: string,
  token: string,
  secret: string,
  attributes: {
    maxAge?: number;
    path?: string;
    domain?: string;
    httpOnly?: boolean;
    secure?: boolean;
    sameSite?: string;
  },
): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(token)));
  let binary = "";
  for (const byte of mac) binary += String.fromCharCode(byte);
  const value = encodeURIComponent(`${token}.${btoa(binary)}`);
  let cookie = `${name}=${value}`;
  if (typeof attributes.maxAge === "number" && attributes.maxAge >= 0) {
    cookie += `; Max-Age=${Math.floor(attributes.maxAge)}`;
  }
  if (attributes.domain) cookie += `; Domain=${attributes.domain}`;
  if (attributes.path) cookie += `; Path=${attributes.path}`;
  if (attributes.httpOnly) cookie += "; HttpOnly";
  if (attributes.secure) cookie += "; Secure";
  if (attributes.sameSite) {
    const site = attributes.sameSite;
    cookie += `; SameSite=${site.charAt(0).toUpperCase()}${site.slice(1)}`;
  }
  return cookie;
}
