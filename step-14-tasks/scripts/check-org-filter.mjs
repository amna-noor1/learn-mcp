import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Scans src/index.ts. A sales query must name the company with org_id = $n,
// and the .query() call must sit inside a forTenant(...) callback.
// Run from anywhere: node scripts/check-org-filter.mjs

const TABLES = [
  "sales.categories",
  "sales.customers",
  "sales.products",
  "sales.orders",
  "sales.order_items",
  "sales.company_settings",
  "sales.company_playbook",
  "sales.imports",
  "sales.import_rows",
  "sales.reports",
  "sales.policy_documents",
  "sales.policy_passages",
  "staging.flat_sales",
  "public.tenants",
];

function usesTable(sql, table) {
  return new RegExp(table.replace(".", "\\.") + "\\b", "i").test(sql);
}

function tablesIn(sql) {
  return TABLES.filter((table) => usesTable(sql, table));
}

function hasOrgFilter(sql) {
  const body = sql.replace(/\/\*[\s\S]*?\*\//g, "").replace(/--[^\n]*/g, "");
  return /org_id\s*=\s*\$\d+/.test(body);
}

function peekString(code, index) {
  let i = index;
  while (code[i] === " " || code[i] === "\n" || code[i] === "\r" || code[i] === "\t") i++;
  const quote = code[i];
  if (quote !== "`" && quote !== '"' && quote !== "'") return "";
  i++;
  let text = "";
  while (i < code.length && code[i] !== quote) {
    if (code[i] === "\\") {
      text += code[i + 1] || "";
      i += 2;
      continue;
    }
    text += code[i];
    i++;
  }
  return text;
}

export function findProblems(code) {
  const problems = [];
  let i = 0;
  let line = 1;
  let depth = 0;
  const guardDepths = [];
  let pendingGuard = false;

  function bump(text) {
    for (const ch of text) if (ch === "\n") line++;
  }

  while (i < code.length) {
    if (code[i] === "/" && code[i + 1] === "/") {
      while (i < code.length && code[i] !== "\n") i++;
      continue;
    }
    if (code[i] === "/" && code[i + 1] === "*") {
      i += 2;
      while (i < code.length && !(code[i] === "*" && code[i + 1] === "/")) {
        if (code[i] === "\n") line++;
        i++;
      }
      i += 2;
      continue;
    }

    if (code[i] === "`" || code[i] === '"' || code[i] === "'") {
      const quote = code[i];
      const startLine = line;
      i++;
      let text = "";
      while (i < code.length && code[i] !== quote) {
        if (code[i] === "\\") {
          text += code[i + 1] || "";
          if (code[i + 1] === "\n") line++;
          i += 2;
          continue;
        }
        if (code[i] === "\n") line++;
        text += code[i];
        i++;
      }
      i++;
      if (quote === "`") {
        const used = tablesIn(text);
        if (used.length && !hasOrgFilter(text)) {
          problems.push(`line ${startLine}: query on ${used.join(", ")} has no org_id = $ parameter`);
        }
      }
      continue;
    }

    if (code.startsWith("forTenant", i) && !/[A-Za-z0-9_]/.test(code[i - 1] || "")) {
      const after = code.slice(i + "forTenant".length);
      if (/^\s*\(/.test(after)) {
        pendingGuard = true;
        i += "forTenant".length;
        continue;
      }
    }

    if (code[i] === "{") {
      depth++;
      if (pendingGuard) {
        guardDepths.push(depth);
        pendingGuard = false;
      }
      i++;
      continue;
    }
    if (code[i] === "}") {
      if (guardDepths.length && depth === guardDepths[guardDepths.length - 1]) guardDepths.pop();
      depth--;
      i++;
      continue;
    }
    if (code[i] === "(" || code[i] === "[") {
      depth++;
      i++;
      continue;
    }
    if (code[i] === ")" || code[i] === "]") {
      depth--;
      i++;
      continue;
    }

    if (code.startsWith(".query(", i)) {
      const arg = peekString(code, i + ".query(".length);
      const trivial = /^(begin|commit|rollback)$/i.test(arg) || /set_config\(/.test(arg);
      const business = tablesIn(arg).length > 0;
      const inside = guardDepths.length > 0;
      // A variable argument can be any of the SQL strings above, so it has to run inside forTenant.
      if (!trivial && !inside && (business || arg === "")) {
        problems.push(`line ${line}: query runs outside forTenant`);
      }
      bump(code.slice(i, i + ".query".length));
      i += ".query".length;
      continue;
    }

    if (code[i] === "\n") line++;
    i++;
  }

  return problems;
}

function isDirectRun() {
  if (!process.argv[1]) return false;
  return path.resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase();
}

function selfTest() {
  const samples = [
    {
      name: "filtered query inside forTenant",
      bad: false,
      code: "const sql = `select * from sales.orders where org_id = $1`;\nawait forTenant(env, id, async (db) => {\n  await db.query(sql, [id]);\n});\n",
    },
    {
      name: "join on org_id is not a company filter",
      bad: true,
      code: "const sql = `select * from sales.orders o join sales.order_items i on i.org_id = o.org_id`;\nawait forTenant(env, id, async (db) => {\n  await db.query(sql);\n});\n",
    },
    {
      name: "query outside forTenant",
      bad: true,
      code: "const sql = `select * from sales.orders where org_id = $1`;\nawait db.query(sql);\n",
    },
    {
      name: "transaction statements in the helper",
      bad: false,
      code: "async function forTenant(env, orgId, fn) {\n  await client.query(\"begin\");\n  await client.query(\"select set_config('app.tenant_id', $1, true)\", [orgId]);\n  await client.query(\"commit\");\n}\n",
    },
  ];
  const failed = samples.filter((sample) => {
    const found = findProblems(sample.code);
    const ok = sample.bad ? found.length > 0 : found.length === 0;
    if (!ok) console.log("SELF-TEST FAIL", sample.name, found);
    return !ok;
  });
  if (failed.length === 0) console.log("self-test passed");
  return failed.length === 0;
}

function sourceFiles() {
  const dir = fileURLToPath(new URL("../src/", import.meta.url));
  return fs
    .readdirSync(dir)
    .filter((name) => name.endsWith(".ts"))
    .map((name) => path.join(dir, name));
}

if (isDirectRun()) {
  if (process.argv.includes("--self-test") && !selfTest()) {
    process.exitCode = 1;
  } else {
    const problems = [];
    for (const file of sourceFiles()) {
      for (const problem of findProblems(fs.readFileSync(file, "utf8"))) {
        problems.push(`${path.basename(file)} ${problem}`);
      }
    }
    if (problems.length === 0) {
      console.log("org filter check passed");
    } else {
      for (const problem of problems) console.log("FAIL", problem);
      console.log(`${problems.length} CHECK(S) FAILED`);
      process.exitCode = 1;
    }
  }
}
