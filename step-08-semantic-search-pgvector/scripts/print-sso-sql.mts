import { DatabaseSync } from "node:sqlite";
import { writeFileSync } from "node:fs";
import { betterAuth } from "better-auth";
import { jwt, organization } from "better-auth/plugins";
import { mcp } from "@better-auth/mcp";
import { sso } from "@better-auth/sso";
import { getMigrations } from "better-auth/db/migration";

const baseURL = "https://learn-mcp-step-08.amna-noor.workers.dev";
const auth = betterAuth({
  database: new DatabaseSync(":memory:"),
  secret: "schema-generation-only-secret-32-chars-min",
  baseURL,
  disabledPaths: ["/token"],
  emailAndPassword: { enabled: true },
  plugins: [
    jwt({ disableSettingJwtHeader: true }),
    organization(),
    sso({ organizationProvisioning: { defaultRole: "member" } }),
    mcp({
      loginPage: "/sign-in",
      consentPage: "/consent",
      resource: `${baseURL}/mcp`,
      allowDynamicClientRegistration: true,
      allowUnauthenticatedClientRegistration: true,
      clientRegistrationDefaultApplicationType: "infer",
    }),
  ],
});

const plan = await getMigrations(auth.options, { throwOnUnsafe: false });
const sql = await plan.compileMigrations();
const statements = sql
  .split(/;\s*\n/)
  .map((part) => part.trim())
  .filter((part) => /sso/i.test(part));
const migration = [
  "-- SSO providers are linked to one organization. The client secret stays in this table.",
  "-- Apply with the other D1 auth migrations. No MCP tool writes this table.",
  "",
  statements.map((part) => (part.endsWith(";") ? part : part + ";")).join("\n\n"),
  "",
].join("\n");
writeFileSync("migrations/0002_sso.sql", migration);
const api = Object.keys(auth.api).filter((name) => /sso|oidc|provider/i.test(name)).sort();
console.log("sso statements", statements.length);
console.log(api.join(", "));
