import { redact } from "../db/secrets.mjs";

const ACCOUNT_ID = "1a666a32f960e6fbdff1fa773674d6d2";
const MODEL = "@cf/baai/bge-m3";

// Calls Workers AI from this machine. The token stays in the request header and is never printed.
export async function embedWithToken(token, texts) {
  if (!token || !token.trim()) throw new Error("WORKERS_AI_API_TOKEN must be set in the process environment");
  const response = await fetch("https://api.cloudflare.com/client/v4/accounts/" + ACCOUNT_ID + "/ai/run/" + MODEL, {
    method: "POST",
    headers: {
      Authorization: "Bearer " + token.trim(),
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ text: texts }),
  });
  let payload;
  try {
    payload = await response.json();
  } catch {
    throw new Error("Workers AI returned a response that was not JSON");
  }
  if (!payload || payload.success !== true) {
    const message = payload && payload.errors && payload.errors[0] ? payload.errors[0].message : "Workers AI request failed";
    throw new Error(redact(String(message)));
  }
  const data = payload.result && payload.result.data;
  if (!Array.isArray(data)) throw new Error("Workers AI returned no vectors");
  return data;
}
