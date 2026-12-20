import { spawn } from "node:child_process";

const child = spawn(process.env.ComSpec || "cmd.exe", ["/d", "/s", "/c", "npx", "wrangler", "hyperdrive", "list"], {
  windowsHide: true,
  stdio: ["ignore", "pipe", "pipe"],
  env: { ...process.env, CI: "true" },
});
let out = "";
child.stdout.on("data", (chunk) => {
  out += chunk;
});
child.on("close", (code) => {
  const names = [...out.matchAll(/"name"\s*:\s*"([^"]+)"/g)].map((match) => match[1]);
  console.log("code", code);
  console.log("count", names.length);
  console.log(names.join(", "));
});
