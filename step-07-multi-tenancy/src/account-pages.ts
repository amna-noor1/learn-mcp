import { createAuth } from "./auth";
import { chooseCompany, listCompaniesForUser, acceptInvitation } from "./membership";
import { acceptInvitePage, chooseCompanyPage, companySsoPage, pageMessage } from "./pages";
import type { D1Like } from "./membership";

type Env = {
  DB: D1Like;
  BETTER_AUTH_SECRET: string;
  BETTER_AUTH_URL: string;
};

type SessionShape = {
  user: { id: string; email: string; emailVerified: boolean };
  session: { id: string; activeOrganizationId?: string | null };
};

function html(body: string): Response {
  return new Response(body, { headers: { "content-type": "text/html; charset=utf-8" } });
}

function safeNext(value: string): string | null {
  const authorize = value.startsWith("/api/auth/oauth2/authorize?");
  const consent = value.startsWith("/consent?");
  if (!authorize && !consent) return null;
  if (value.includes("\\") || value.includes("//") || value.includes("\n") || value.includes("\r")) return null;
  return value;
}

async function sessionOf(env: Env, request: Request): Promise<SessionShape | null> {
  const result = await createAuth(env).api.getSession({ headers: request.headers });
  if (!result || !result.user || !result.session) return null;
  return result as SessionShape;
}

// The company has to be on this session before consent issues a token. /mcp
// reads that same session id from the token's sid claim.
async function ensureCompany(
  env: Env,
  session: SessionShape,
): Promise<{ ok: true } | { ok: false; message: string } | { ok: false; choose: { id: string; name: string; role: string }[] }> {
  if (session.session.activeOrganizationId) return { ok: true };
  let companies = await listCompaniesForUser(env.DB, session.user.id);
  if (companies.length === 0) {
    const auth = createAuth(env);
    await (auth.api as { createOrganization: (input: { body: { name: string; slug: string; userId: string } }) => Promise<unknown> }).createOrganization({
      body: {
        name: "My company",
        slug: "co-" + session.user.id.slice(0, 8).toLowerCase(),
        userId: session.user.id,
      },
    });
    companies = await listCompaniesForUser(env.DB, session.user.id);
  }
  if (companies.length === 1) {
    const chosen = await chooseCompany(env.DB, session.session.id, session.user.id, companies[0].id);
    if (!chosen.ok) return { ok: false, message: chosen.message };
    return { ok: true };
  }
  if (companies.length === 0) return { ok: false, message: "Could not choose a company. Sign in again." };
  return { ok: false, choose: companies };
}

function companyGate(
  ensured: { ok: true } | { ok: false; message: string } | { ok: false; choose: { id: string; name: string; role: string }[] },
  nextRaw: string,
): Response | null {
  if (ensured.ok) return null;
  if ("message" in ensured) return html(pageMessage(ensured.message));
  const next = safeNext(nextRaw);
  if (!next) return html(pageMessage("Sign in again and pick a company."));
  return html(chooseCompanyPage(ensured.choose, next));
}

// Browser pages only. The model never calls these. A posted company id is checked
// against the signed-in person's memberships, and only on a session that has no
// company yet.
export async function handleAccountPages(request: Request, env: Env): Promise<Response | null> {
  const url = new URL(request.url);
  const path = url.pathname;

  if (path === "/setup-companies") {
    return new Response("Not found", {
      status: 404,
      headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
    });
  }

  if (path === "/api/auth/oauth2/authorize" && request.method === "GET" && url.searchParams.has("sig")) {
    const session = await sessionOf(env, request);
    if (!session) return null;
    return companyGate(await ensureCompany(env, session), url.pathname + url.search);
  }

  // Sign-in with an OAuth query continues here, not at the signed authorize URL.
  // Pick the company on this session before the consent page can issue a token.
  if (path === "/consent" && request.method === "GET") {
    const session = await sessionOf(env, request);
    if (!session) return html(pageMessage("Sign in again and pick a company."));
    return companyGate(await ensureCompany(env, session), url.pathname + url.search);
  }

  if (path === "/choose-company" && request.method === "POST") {
    const session = await sessionOf(env, request);
    if (!session) return html(pageMessage("Sign in again and pick a company."));
    const form = await request.formData();
    const orgId = String(form.get("organizationId") ?? "");
    const next = safeNext(String(form.get("next") ?? ""));
    const chosen = await chooseCompany(env.DB, session.session.id, session.user.id, orgId);
    if (!chosen.ok) return html(pageMessage(chosen.message));
    if (!next) return html(pageMessage("Company chosen. Go back to the app and connect again."));
    return Response.redirect(new URL(next, env.BETTER_AUTH_URL), 302);
  }

  if (path === "/accept-invite" && request.method === "GET") {
    const session = await sessionOf(env, request);
    if (!session) return html(pageMessage("Sign in first, then open this invitation again."));
    return html(acceptInvitePage(url.searchParams.get("id") ?? ""));
  }

  if (path === "/accept-invite" && request.method === "POST") {
    const session = await sessionOf(env, request);
    if (!session) return html(pageMessage("Sign in first, then open this invitation again."));
    const form = await request.formData();
    const invitationId = String(form.get("invitationId") ?? "");
    const accepted = await acceptInvitation(
      env.DB,
      {
        id: session.user.id,
        email: session.user.email,
        emailVerified: session.user.emailVerified === true,
      },
      invitationId,
    );
    if (!accepted.ok) return html(pageMessage(accepted.message));
    return html(pageMessage(`You joined ${accepted.companyName}. Disconnect and connect again, then pick that company.`));
  }

  if (path === "/company-sso" && request.method === "GET") {
    const session = await sessionOf(env, request);
    if (!session || !session.session.activeOrganizationId) {
      return html(pageMessage("Sign in and pick a company, then open this page again."));
    }
    const owner = await env.DB
      .prepare("SELECT role FROM member WHERE userId = ? AND organizationId = ?")
      .bind(session.user.id, session.session.activeOrganizationId)
      .first<{ role: string }>();
    if (owner?.role !== "owner") return html(pageMessage("Only the company owner can link an identity provider."));
    return html(companySsoPage());
  }

  if (path === "/company-sso" && request.method === "POST") {
    const session = await sessionOf(env, request);
    const orgId = session?.session.activeOrganizationId;
    if (!session || !orgId) return html(pageMessage("Sign in and pick a company, then open this page again."));
    const owner = await env.DB
      .prepare("SELECT role FROM member WHERE userId = ? AND organizationId = ?")
      .bind(session.user.id, orgId)
      .first<{ role: string }>();
    if (owner?.role !== "owner") return html(pageMessage("Only the company owner can link an identity provider."));
    const form = await request.formData();
    const providerId = String(form.get("providerId") ?? "").trim();
    const issuer = String(form.get("issuer") ?? "").trim();
    const domain = String(form.get("domain") ?? "").trim().toLowerCase();
    const clientId = String(form.get("clientId") ?? "").trim();
    const clientSecret = String(form.get("clientSecret") ?? "");
    if (!/^[a-z0-9-]{1,40}$/.test(providerId) || !issuer.startsWith("https://") || !/^[a-z0-9.-]+\.[a-z]{2,}$/.test(domain)) {
      return html(pageMessage("Check the provider id, the https issuer, and the email domain."));
    }
    if (!clientId || !clientSecret) return html(pageMessage("The client id and client secret are required."));
    try {
      await createAuth(env).api.registerSSOProvider({
        body: {
          providerId,
          issuer,
          domain,
          organizationId: orgId,
          oidcConfig: { clientId, clientSecret },
        },
        headers: request.headers,
      });
    } catch {
      return html(pageMessage("Could not link that identity provider."));
    }
    return html(pageMessage("Linked. Staff can sign in with this provider id and join this company as members."));
  }

  return null;
}
