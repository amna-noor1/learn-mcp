import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Tool inputs must not name a company or a user. The company comes from the token.
const FORBIDDEN = /\b(org_id|orgId|user_id|userId|organizationId|organization_id|company_id|companyId)\s*:/;

function schemaBlocks(code) {
  const blocks = [];
  const re = /(?:inputSchema|argsSchema)\s*:|z\.object\s*\(/g;
  let match;
  while ((match = re.exec(code))) {
    blocks.push(code.slice(match.index, match.index + 1500));
  }
  return blocks;
}

function problemsIn(file, code) {
  const problems = [];
  schemaBlocks(code).forEach((block, index) => {
    if (FORBIDDEN.test(block)) problems.push(`${file} schema ${index + 1} accepts a company or user id`);
  });
  return problems;
}

const dir = fileURLToPath(new URL("../src/", import.meta.url));
const files = fs.readdirSync(dir).filter((name) => name.endsWith(".ts"));
const problems = [];
for (const name of files) {
  problems.push(...problemsIn(name, fs.readFileSync(path.join(dir, name), "utf8")));
}
if (problems.length === 0) {
  console.log("tool input check passed");
} else {
  for (const problem of problems) console.log("FAIL", problem);
  process.exitCode = 1;
}
