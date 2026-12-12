import { betterAuth } from "better-auth";
import { jwt, organization } from "better-auth/plugins";
import { mcp } from "@better-auth/mcp";
import { getOAuthProviderState } from "@better-auth/oauth-provider";
import { sso } from "@better-auth/sso";
import { oauthAttempt, pickMatches } from "./company-pick";
import { chooseCompany, clearCompanyChoice, listCompaniesForUser, type D1Like } from "./membership";

// One function builds the auth config, so the Worker and the schema tool use the same plugins.
export function makeAuth(database: any, secret: string, baseURL: string) {
  return betterAuth({
    database,
    secret,
    baseURL,
    disabledPaths: ["/token"],
    emailAndPassword: { enabled: true },
    // This server sends no mail. The address on the new account is the verified
    // email an invitation is matched against. A different address cannot accept.
    databaseHooks: {
      user: {
        create: {
          before: async (user: Record<string, unknown>) => ({
            data: { ...user, emailVerified: true },
          }),
        },
      },
    },
    plugins: [
      jwt({ disableSettingJwtHeader: true }),
      organization(),
      // Staff who sign in through a company's OIDC provider join that organization as member.
      // The client secret stays in the auth database. No MCP tool accepts it.
      sso({
        organizationProvisioning: { defaultRole: "member" },
      }),
      mcp({
        loginPage: "/sign-in",
        consentPage: "/consent",
        resource: `${baseURL}/mcp`,
        // Fallback for clients that still register themselves (DCR). CIMD comes later.
        allowDynamicClientRegistration: true,
        allowUnauthenticatedClientRegistration: true,
        clientRegistrationDefaultApplicationType: "infer",
          // Runs before a code can be issued, including when this sign-in already
          // consented or the browser still has an earlier company. A new connection
          // with more than one company always stops at the picker. The company
          // already stored on this session is left alone: it belongs to the token
          // that was issued for it. The continuation after an explicit pick is the
          // only time that cookie may let this session through.
          postLogin: {
            page: "/pick-company",
            consentReferenceId: async () => undefined,
            shouldRedirect: async ({ headers, user, session, isContinuation }) => {
              const db = database as D1Like;
              const userId = String(user.id ?? "");
              const row = session as { id?: string; activeOrganizationId?: string | null };
              const sessionId = String(row.id ?? "");
              const companies = await listCompaniesForUser(db, userId);
              if (companies.length === 0) return true;
              const current = row.activeOrganizationId ?? null;
              if (companies.length === 1) {
                if (current === companies[0].id) return false;
                if (current) {
                  const cleared = await clearCompanyChoice(db, sessionId, userId);
                  if (!cleared) return true;
                }
                const chosen = await chooseCompany(db, sessionId, userId, companies[0].id);
                return !chosen.ok;
              }
              if (isContinuation) {
                const state = await getOAuthProviderState();
                const attempt = oauthAttempt(state?.query ?? "");
                const memberOfCurrent = current != null && companies.some((company) => company.id === current);
                if (
                  memberOfCurrent &&
                  attempt &&
                  (await pickMatches(headers.get("cookie") ?? "", secret, sessionId, attempt))
                ) {
                  return false;
                }
              }
              return true;
            },
          },
      }),
    ],
  });
}

export function createAuth(env: { DB: unknown; BETTER_AUTH_SECRET: string; BETTER_AUTH_URL: string }) {
  return makeAuth(env.DB, env.BETTER_AUTH_SECRET, env.BETTER_AUTH_URL);
}