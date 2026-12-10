export const signInPage = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Sign in</title>
<style>body{font-family:system-ui,sans-serif;max-width:380px;margin:60px auto;padding:0 16px}input,button{width:100%;padding:10px;margin:6px 0;font-size:16px}pre{white-space:pre-wrap;color:#b00}</style></head><body>
<h2>Stockroom notes</h2>
<p>Sign in, or create an account, to connect your notes.</p>
<input id="name" placeholder="Name (only for sign up)">
<input id="email" type="email" placeholder="Email">
<input id="password" type="password" placeholder="Password (8+ characters)">
<button id="in">Sign in</button>
<button id="up">Create account</button>
<pre id="out"></pre>
<script>
const q = location.search.slice(1);
const out = document.getElementById("out");
async function go(path, body) {
  out.textContent = "Working...";
  const r = await fetch("/api/auth" + path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    credentials: "same-origin",
    body: JSON.stringify({ ...body, oauth_query: q }),
  });
  let data = null;
  try { data = await r.json(); } catch (e) {}
  if (!r.ok) { out.textContent = "Error: " + JSON.stringify(data); return; }
  const url = data && (data.url || data.redirectTo || data.redirect_to);
  if (url) { location.href = url; return; }
  out.textContent = "Signed in. If nothing happens, go back to the app and try again. " + JSON.stringify(data);
}
const val = (id) => document.getElementById(id).value;
document.getElementById("in").onclick = () => go("/sign-in/email", { email: val("email"), password: val("password") });
document.getElementById("up").onclick = () => go("/sign-up/email", { name: val("name") || val("email"), email: val("email"), password: val("password") });
</script></body></html>`;

export const consentPage = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Allow access</title>
<style>body{font-family:system-ui,sans-serif;max-width:380px;margin:60px auto;padding:0 16px}button{width:100%;padding:10px;margin:6px 0;font-size:16px}pre{white-space:pre-wrap;color:#b00}</style></head><body>
<h2>Allow access?</h2>
<p>An AI app wants to read and change your Stockroom notes. You can sign out and revoke this later.</p>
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