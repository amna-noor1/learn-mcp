import { betterAuth } from "better-auth";
import { jwt, organization } from "better-auth/plugins";
import { mcp } from "@better-auth/mcp";

// One function builds the auth config, so the Worker and the schema tool use the same plugins.
export function makeAuth(database: any, secret: string, baseURL: string) {
  return betterAuth({
    database,
    secret,
    baseURL,
    disabledPaths: ["/token"],
    emailAndPassword: { enabled: true },
    plugins: [
      jwt({ disableSettingJwtHeader: true }),
      organization(),
      mcp({
        loginPage: "/sign-in",
        consentPage: "/consent",
        resource: `${baseURL}/mcp`,
        // Fallback for clients that still register themselves (DCR). CIMD comes later.
        allowDynamicClientRegistration: true,
        allowUnauthenticatedClientRegistration: true,
        clientRegistrationDefaultApplicationType: "infer",
      }),
    ],
  });
}

export function createAuth(env: { DB: unknown; BETTER_AUTH_SECRET: string; BETTER_AUTH_URL: string }) {
  return makeAuth(env.DB, env.BETTER_AUTH_SECRET, env.BETTER_AUTH_URL);
}