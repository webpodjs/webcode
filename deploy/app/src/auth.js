// GitHub's device code flow for the workbench (patch github-device-code-proxy): github.com's /login/device/code and
// /login/oauth/access_token send no CORS headers, so the web worker extension host reaches them through this proxy,
// under /_auth/github/. The proxy uses WebCode's OAuth app: it replaces the client id the extension sends (the
// built-in one is Microsoft's) with GITHUB_CLIENT_ID. The device code flow needs no client secret.
// Runtime-neutral (standard fetch/Request/Response): the Cloudflare Worker and the Node dev server both use it.

/** WebCode's GitHub OAuth app (device flow enabled): the dev server's default; wrangler.toml sets the Worker's. */
export const WEBCODE_GITHUB_CLIENT_ID = "Ov23limKQr0p5Njf9He6";

const GITHUB = "https://github.com";
const ROUTES = {
  "/login/device/code": new Set(["client_id", "scope"]),
  "/login/oauth/access_token": new Set(["client_id", "device_code", "grant_type"]),
};
const DEVICE_GRANT = "urn:ietf:params:oauth:grant-type:device_code";
const MAX_BODY = 8 * 1024;
/** Tries of a request GitHub answers 429 (its rate, from the Worker's shared addresses). */
const RATE_LIMIT_ATTEMPTS = 3;

const COMMON = {
  "Access-Control-Allow-Origin": "*",
  "Cross-Origin-Resource-Policy": "cross-origin",
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
};

const json = (status, body) => new Response(JSON.stringify(body) + "\n", { status, headers: { "Content-Type": "application/json", ...COMMON } });

/**
 * Answers a request below `mount` (e.g. "/_auth/github"); null for other paths.
 * @param {Request} req
 * @param {{ mount?: string, clientId?: string, fetch?: typeof fetch }} [options]
 */
export async function handleGitHubAuth(req, { mount = "/_auth/github", clientId, fetch: doFetch = fetch } = {}) {
  const url = new URL(req.url);
  if (url.pathname !== mount && !url.pathname.startsWith(mount + "/")) return null;
  const path = url.pathname.slice(mount.length);
  const allowed = ROUTES[path];
  if (!allowed) return json(404, { error: "not_found" });
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: { ...COMMON, "Access-Control-Allow-Methods": "POST", "Access-Control-Allow-Headers": "accept, content-type", "Access-Control-Max-Age": "86400" } });
  }
  if (req.method !== "POST") return json(405, { error: "method_not_allowed" });
  if (!clientId) return json(503, { error: "not_configured", error_description: "GitHub sign-in is not configured on this site (GITHUB_CLIENT_ID)." });

  // Parameters in the query (as the extension sends them) or a form or JSON body; only the flow's own.
  const params = new URLSearchParams();
  const add = (k, v) => { if (allowed.has(k) && typeof v === "string") params.set(k, v); };
  url.searchParams.forEach((v, k) => add(k, v));
  const body = await req.text();
  if (body.length > MAX_BODY) return json(413, { error: "too_large" });
  if (body) {
    const type = req.headers.get("content-type") || "";
    if (type.includes("json")) {
      try {
        for (const [k, v] of Object.entries(JSON.parse(body))) add(k, v);
      } catch {
        return json(400, { error: "invalid_request" });
      }
    } else new URLSearchParams(body).forEach((v, k) => add(k, v));
  }
  params.set("client_id", clientId);
  if (path === "/login/oauth/access_token" && (params.get("grant_type") !== DEVICE_GRANT || !params.get("device_code"))) {
    return json(400, { error: "unsupported_grant_type", error_description: "Only the device code flow is supported." });
  }

  // GitHub turns some of these requests down for its rate (429, "Access to this site has been restricted") when they
  // come from the Worker's addresses, which many share; another of them may let the same request through: asked again,
  // twice at most (the body is the proxy's own, sent again as it is).
  let res;
  try {
    for (let attempt = 0; attempt < RATE_LIMIT_ATTEMPTS; attempt++) {
      await res?.body?.cancel();
      res = await doFetch(GITHUB + path, {
        method: "POST",
        headers: { Accept: "application/json", "Content-Type": "application/x-www-form-urlencoded", "User-Agent": "WebCode" },
        body: params.toString(),
      });
      if (res.status !== 429) break;
    }
  } catch {
    return json(502, { error: "github_unreachable" });
  }
  return new Response(await res.text(), { status: res.status, headers: { "Content-Type": res.headers.get("content-type") || "application/json", ...COMMON } });
}
