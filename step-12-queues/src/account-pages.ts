import { createAuth } from "./auth";
import { oauthAttempt, pickCookie, pickMac, signedSessionCookie, validOauthQuery } from "./company-pick";
import { chooseCompany, clearCompanyChoice, listCompaniesForUser, acceptInvitation } from "./membership";
import { acceptInvitePage, chooseCompanyPage, companySsoPage, continueConnectionPage, pageMessage } from "./pages";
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

// The company has to be on this connection's session before a token is issued.
// /mcp reads that session id from the token's sid claim. A company already
// stored on an earlier session is not reused, and it is not cleared: that
// session still belongs to the token that was issued for it.
async function ensureCompany(
  env: Env,
  session: SessionShape,
): Promise<{ ok: true } | { ok: false; message: string } | { ok: false; choose: { id: string; name: string; role: string }[] }> {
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
  if (companies.length === 0) return { ok: false, message: "Could not choose a company. Sign in again." };

  const current = session.session.activeOrganizationId ?? null;
  const memberOfCurrent = current != null && companies.some((company) => company.id === current);
  if (companies.length === 1) {
    if (memberOfCurrent) return { ok: true };
    if (current) {
      const cleared = await clearCompanyChoice(env.DB, session.session.id, session.user.id);
      if (!cleared) return { ok: false, message: "Sign in again and pick a company." };
    }
    const chosen = await chooseCompany(env.DB, session.session.id, session.user.id, companies[0].id);
    if (!chosen.ok) return { ok: false, message: chosen.message };
    return { ok: true };
  }

  return { ok: false, choose: companies };
}

// A session that already has a company cannot accept another pick. Start a
// blank session and point the browser at it, leaving the earlier one in place.
async function blankSessionCookie(env: Env, userId: string): Promise<string | null> {
  const auth = createAuth(env);
  const ctx = await auth.$context as {
    secret: string;
    authCookies: {
      sessionToken: {
        name: string;
        attributes: {
          maxAge?: number;
          path?: string;
          domain?: string;
          httpOnly?: boolean;
          secure?: boolean;
          sameSite?: string;
        };
      };
    };
    internalAdapter: { createSession: (id: string) => Promise<{ token?: string }> };
  };
  const created = await ctx.internalAdapter.createSession(userId);
  if (!created?.token) return null;
  return signedSessionCookie(
    ctx.authCookies.sessionToken.name,
    created.token,
    ctx.secret,
    ctx.authCookies.sessionToken.attributes,
  );
}

async function pickerResponse(
  env: Env,
  session: SessionShape,
  companies: { id: string; name: string; role: string }[],
  next: string,
  oauthQuery: string,
): Promise<Response> {
  const headers = new Headers({
    "content-type": "text/html; charset=utf-8",
    "cache-control": "no-store",
  });
  if (session.session.activeOrganizationId) {
    const cookie = await blankSessionCookie(env, session.user.id);
    if (!cookie) return html(pageMessage("Sign in again and pick a company."));
    headers.append("set-cookie", cookie);
  }
  return new Response(chooseCompanyPage(companies, next, oauthQuery), { headers });
}

async function companyGate(
  env: Env,
  session: SessionShape,
  ensured: { ok: true } | { ok: false; message: string } | { ok: false; choose: { id: string; name: string; role: string }[] },
  nextRaw: string,
): Promise<Response | null> {
  if (ensured.ok) return null;
  if ("message" in ensured) return html(pageMessage(ensured.message));
  const next = safeNext(nextRaw);
  if (!next) return html(pageMessage("Sign in again and pick a company."));
  const query = nextRaw.includes("?") ? nextRaw.slice(nextRaw.indexOf("?") + 1) : "";
  return pickerResponse(env, session, ensured.choose, next, validOauthQuery(query) ? query : "");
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
    return companyGate(env, session, await ensureCompany(env, session), url.pathname + url.search);
  }

  // Sign-in with an OAuth query continues here, not at the signed authorize URL.
  // Pick the company on a blank session before a token can be issued.
  if (path === "/consent" && request.method === "GET") {
    const session = await sessionOf(env, request);
    if (!session) return html(pageMessage("Sign in again and pick a company."));
    return companyGate(env, session, await ensureCompany(env, session), url.pathname + url.search);
  }

  // Better Auth sends a person with more than one company here before it can
  // issue a code. The form is shown every time. A session that already has a
  // company is left as it is, and the form is posted to a new blank session.
  if (path === "/pick-company" && request.method === "GET") {
    const session = await sessionOf(env, request);
    if (!session) return html(pageMessage("Sign in again and pick a company."));
    const query = url.search.startsWith("?") ? url.search.slice(1) : "";
    if (!validOauthQuery(query)) return html(pageMessage("Sign in again and pick a company."));
    const ensured = await ensureCompany(env, session);
    if (!ensured.ok && "message" in ensured) return html(pageMessage(ensured.message));
    if (!ensured.ok) return pickerResponse(env, session, ensured.choose, "", query);
    return html(continueConnectionPage(query));
  }

  if (path === "/choose-company" && request.method === "POST") {
    const session = await sessionOf(env, request);
    if (!session) return html(pageMessage("Sign in again and pick a company."));
    const form = await request.formData();
    const orgId = String(form.get("organizationId") ?? "");
    const oauthQuery = String(form.get("oauth_query") ?? "");
    const next = safeNext(String(form.get("next") ?? ""));
    const chosen = await chooseCompany(env.DB, session.session.id, session.user.id, orgId);
    if (!chosen.ok) return html(pageMessage(chosen.message));
    const attempt = oauthAttempt(validOauthQuery(oauthQuery) ? oauthQuery : (next ?? ""));
    const cookie = attempt
      ? pickCookie(env.BETTER_AUTH_URL, attempt, await pickMac(env.BETTER_AUTH_SECRET, session.session.id, attempt))
      : "";
    if (validOauthQuery(oauthQuery)) {
      const headers = new Headers({ "content-type": "text/html; charset=utf-8" });
      if (cookie) headers.append("set-cookie", cookie);
      return new Response(continueConnectionPage(oauthQuery), { headers });
    }
    if (!next) return html(pageMessage("Company chosen. Go back to the app and connect again."));
    const headers = new Headers({ location: new URL(next, env.BETTER_AUTH_URL).toString() });
    if (cookie) headers.append("set-cookie", cookie);
    return new Response(null, { status: 302, headers });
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
