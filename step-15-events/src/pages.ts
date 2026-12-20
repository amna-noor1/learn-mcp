export const signInPage = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Sign in</title>
<style>body{font-family:system-ui,sans-serif;max-width:380px;margin:60px auto;padding:0 16px}input,button{width:100%;padding:10px;margin:6px 0;font-size:16px}pre{white-space:pre-wrap;color:#b00}</style></head><body>
<h2>Stockroom sales</h2>
<p>Sign in, or create an account, to connect your company. If you belong to more than one company, you pick one next. Connecting again is how you pick the other.</p>
<input id="name" placeholder="Name (only for sign up)">
<input id="email" type="email" placeholder="Email">
<input id="password" type="password" placeholder="Password (8+ characters)">
<button id="in">Sign in</button>
<button id="up">Create account</button>
<p>Company single sign-on uses the provider id your owner set up. The client secret is not entered here.</p>
<input id="provider" placeholder="Company SSO provider id">
<button id="sso">Continue with company SSO</button>
<pre id="out"></pre>
<script>
// Better Auth checks oauth_query whenever it is present. A direct visit, or a
// connection link whose signature was dropped or has expired, must still be able
// to create an account. Only a URL that still carries sig is a signed handoff.
const signedQuery = new URLSearchParams(location.search).has("sig") ? location.search.slice(1) : "";
const out = document.getElementById("out");
async function post(path, body) {
  const r = await fetch("/api/auth" + path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    credentials: "same-origin",
    body: JSON.stringify(body),
  });
  let data = null;
  try { data = await r.json(); } catch (e) {}
  return { ok: r.ok, data };
}
function follow(data) {
  const url = data && (data.url || data.redirectTo || data.redirect_to);
  if (url) { location.href = url; return true; }
  return false;
}
async function go(path, body) {
  out.textContent = "Working...";
  const first = signedQuery ? { ...body, oauth_query: signedQuery } : body;
  let result = await post(path, first);
  if (!result.ok && result.data && result.data.error === "invalid_signature") {
    result = await post(path, body);
  }
  if (!result.ok) { out.textContent = "Error: " + JSON.stringify(result.data); return; }
  if (signedQuery && follow(result.data)) return;
  if (follow(result.data)) return;
  out.textContent = "Signed in. If nothing happens, go back to the app and try again.";
}
const val = (id) => document.getElementById(id).value;
document.getElementById("in").onclick = () => go("/sign-in/email", { email: val("email"), password: val("password") });
document.getElementById("up").onclick = () => go("/sign-up/email", { name: val("name") || val("email"), email: val("email"), password: val("password") });
document.getElementById("sso").onclick = async () => {
  out.textContent = "Working...";
  const r = await fetch("/api/auth/sign-in/sso", {
    method: "POST",
    headers: { "content-type": "application/json" },
    credentials: "same-origin",
    body: JSON.stringify({ providerId: val("provider"), callbackURL: location.origin + "/" }),
  });
  let data = null;
  try { data = await r.json(); } catch (e) {}
  if (!r.ok) { out.textContent = "Error: " + JSON.stringify(data); return; }
  const url = data && (data.url || data.redirectTo || data.redirect_to);
  if (url) { location.href = url; return; }
  out.textContent = "Signed in. If nothing happens, go back to the app and try again.";
};
</script></body></html>`;

export const consentPage = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Allow access</title>
<style>body{font-family:system-ui,sans-serif;max-width:380px;margin:60px auto;padding:0 16px}button{width:100%;padding:10px;margin:6px 0;font-size:16px}pre{white-space:pre-wrap;color:#b00}</style></head><body>
<h2>Allow access?</h2>
<p>An AI app wants to read and change your Stockroom sales data for the company you picked. You can sign out and revoke this later.</p>
<button id="yes">Allow</button>
<button id="no">Deny</button>
<pre id="out"></pre>
<script>
const out = document.getElementById("out");
async function answer(accept) {
  const r = await fetch("/api/auth/oauth2/consent", {
    method: "POST",
    headers: { "content-type": "application/json" },
    credentials: "same-origin",
    body: JSON.stringify({ accept, oauth_query: location.search.slice(1) }),
  });
  let data = null;
  try { data = await r.json(); } catch (e) {}
  if (!r.ok) { out.textContent = "Error: " + JSON.stringify(data); return; }
  const url = data && (data.url || data.redirectTo || data.redirect_to);
  if (url) { location.href = url; return; }
  out.textContent = "Done. " + JSON.stringify(data);
}
document.getElementById("yes").onclick = () => answer(true);
document.getElementById("no").onclick = () => answer(false);
</script></body></html>`;

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (ch) => {
    if (ch === "&") return "&amp;";
    if (ch === "<") return "&lt;";
    if (ch === ">") return "&gt;";
    if (ch === '"') return "&quot;";
    return "&#39;";
  });
}

export function pageMessage(message: string): string {
  return `<!doctype html><html><head><meta charset="utf-8"><title>Stockroom</title></head><body><p>${escapeHtml(message)}</p></body></html>`;
}

export function chooseCompanyPage(
  companies: { id: string; name: string; role: string }[],
  next: string,
  oauthQuery = "",
): string {
  const buttons = companies
    .map(
      (company) =>
        `<button name="organizationId" value="${escapeHtml(company.id)}" type="submit">${escapeHtml(company.name)} (${escapeHtml(company.role)})</button>`,
    )
    .join("");
  const oauth = oauthQuery
    ? `<input type="hidden" name="oauth_query" value="${escapeHtml(oauthQuery)}">`
    : "";
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Choose a company</title>
<style>body{font-family:system-ui,sans-serif;max-width:420px;margin:60px auto;padding:0 16px}button{width:100%;padding:10px;margin:6px 0;font-size:16px}</style></head><body>
<h2>Which company is this connection for?</h2>
<p>This choice is stored on this sign-in only. To work in another company later, sign in again and pick that one. No tool can switch it.</p>
<form method="post" action="/choose-company">
<input type="hidden" name="next" value="${escapeHtml(next)}">
${oauth}
${buttons}
</form></body></html>`;
}

// Shown after the company is stored, so the browser can resume the OAuth flow.
export function continueConnectionPage(oauthQuery: string): string {
  return `<!doctype html><html><head><meta charset="utf-8"><title>Stockroom</title></head><body>
<p>Continuing to your company.</p>
<script>
const oauthQuery = ${JSON.stringify(oauthQuery)};
fetch("/api/auth/oauth2/continue", {
  method: "POST",
  headers: { "content-type": "application/json" },
  credentials: "same-origin",
  body: JSON.stringify({ postLogin: true, oauth_query: oauthQuery }),
}).then(function (r) { return r.json(); }).then(function (data) {
  const url = data && (data.url || data.redirectTo || data.redirect_to);
  if (url) location.href = url;
}).catch(function () {});
</script></body></html>`;
}

export function companySsoPage(): string {
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Company SSO</title>
<style>body{font-family:system-ui,sans-serif;max-width:460px;margin:60px auto;padding:0 16px}input,button{width:100%;padding:10px;margin:6px 0;font-size:16px}</style></head><body>
<h2>Link this company's identity provider</h2>
<p>Only the owner of the company on this sign-in can do this. Staff who sign in through it join this company as members. The client secret is stored for sign-in and is not a tool the model can call.</p>
<form method="post" action="/company-sso">
<input name="providerId" placeholder="Provider id, such as acme-entra" required>
<input name="issuer" placeholder="https://login.example.com/tenant" required>
<input name="domain" placeholder="Staff email domain, such as acme.example" required>
<input name="clientId" placeholder="OIDC client id" required>
<input name="clientSecret" type="password" placeholder="OIDC client secret" required>
<button type="submit">Link provider</button>
</form></body></html>`;
}

export function acceptInvitePage(invitationId: string): string {
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Accept invitation</title>
<style>body{font-family:system-ui,sans-serif;max-width:420px;margin:60px auto;padding:0 16px}button{padding:10px 16px;font-size:16px}</style></head><body>
<h2>Join this company</h2>
<p>You must be signed in with the email address the invitation was sent to. Stockroom does not send that email itself.</p>
<form method="post" action="/accept-invite">
<input type="hidden" name="invitationId" value="${escapeHtml(invitationId)}">
<button type="submit">Accept invitation</button>
</form></body></html>`;
}