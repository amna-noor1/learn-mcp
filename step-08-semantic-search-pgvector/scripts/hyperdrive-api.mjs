import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { redact } from "../db/secrets.mjs";

const ACCOUNT_ID = "1a666a32f960e6fbdff1fa773674d6d2";
const STEP06_HYPERDRIVE_ID = "c195ee17d1fd4d0ab13498eb7d88d30f";

function tokenFile() {
  const base = process.env.XDG_CONFIG_HOME || path.join(process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming"), "xdg.config");
  return path.join(base, ".wrangler", "config", "default.toml");
}

function readOauthToken() {
  const raw = fs.readFileSync(tokenFile(), "utf8");
  const match = raw.match(/^oauth_token\s*=\s*"([^"]+)"/m);
  if (!match) throw new Error("Wrangler is not logged in");
  return match[1];
}

function stripSecrets(value) {
  if (Array.isArray(value)) return value.map(stripSecrets);
  if (!value || typeof value !== "object") return value;
  const next = {};
  for (const [key, item] of Object.entries(value)) {
    if (/password|connection|token|secret/i.test(key)) continue;
    next[key] = stripSecrets(item);
  }
  return next;
}

async function api(token, method, pathname, body) {
  const response = await fetch("https://api.cloudflare.com/client/v4" + pathname, {
    method,
    headers: {
      Authorization: "Bearer " + token,
      "Content-Type": "application/json",
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const payload = await response.json();
  if (!payload.success) {
    const message = payload.errors && payload.errors[0] ? payload.errors[0].message : "Hyperdrive API request failed";
    throw new Error(redact(message));
  }
  return stripSecrets(payload.result);
}

export function originFromUrl(connectionString) {
  const url = new URL(connectionString);
  if (url.username !== "stockroom_app") {
    throw new Error("Hyperdrive origin must use the stockroom_app user");
  }
  if (url.hostname.includes("-pooler")) {
    throw new Error("Hyperdrive needs the direct host, without -pooler in the host name");
  }
  return {
    host: url.hostname,
    port: url.port ? Number(url.port) : 5432,
    scheme: url.protocol.replace(":", ""),
    database: decodeURIComponent(url.pathname.replace(/^\//, "")),
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
  };
}

// Creates a Hyperdrive config with caching disabled. The origin password is sent
// in the request body, never on a command line, and the response is stripped
// before anything is returned to the caller.
export async function createHyperdrive({ name, connectionString }) {
  const token = readOauthToken();
  const listed = await api(token, "GET", "/accounts/" + ACCOUNT_ID + "/hyperdrive/configs");
  const configs = Array.isArray(listed) ? listed : listed.result || [];
  const existing = configs.find((item) => item && item.name === name);
  if (existing) {
    if (existing.id === STEP06_HYPERDRIVE_ID) {
      throw new Error("Refusing to reuse the step 06 Hyperdrive config");
    }
    if (!existing.caching || existing.caching.disabled !== true) {
      await api(token, "PATCH", "/accounts/" + ACCOUNT_ID + "/hyperdrive/configs/" + existing.id, {
        caching: { disabled: true },
      });
    }
    return existing.id;
  }
  const created = await api(token, "POST", "/accounts/" + ACCOUNT_ID + "/hyperdrive/configs", {
    name,
    origin: originFromUrl(connectionString),
    caching: { disabled: true },
  });
  if (!created || created.id === STEP06_HYPERDRIVE_ID || !/^[0-9a-f]{32}$/.test(created.id)) {
    throw new Error("Hyperdrive was created but no usable id was returned");
  }
  return created.id;
}
