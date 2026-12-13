// Connection strings stay in the process environment. This module never opens
// .dev.vars, and it never prints a value it reads.

export function redact(message) {
  return String(message)
    .replace(/postgres(?:ql)?:\/\/\S+/gi, "[redacted]")
    .replace(/("password"\s*:\s*")[^"]*"/gi, '"password":"[redacted]"');
}

export function requiredSecret(name) {
  const value = process.env[name];
  if (typeof value !== "string" || value.trim() === "") {
    throw new Error(name + " must be set in the process environment");
  }
  return value.trim();
}

// Placeholders from .dev.vars.example are not real databases.
export function isUnsetDatabaseUrl(value) {
  const text = (value || "").trim();
  if (!text) return true;
  return text.includes("password@") || text.includes("REPLACE") || text.includes("dedicated-host");
}
