// Same-origin proxy for the finaudit answering service.
//
// This is a SECOND backend, deliberately on its own route and its own secrets.
// Do not fold it into functions/api/proxy/[[path]].ts:
//
//   /api/proxy/*  → cninfo FastAPI. Stateful job runner, one job at a time,
//                   429 on concurrency, SSE streaming.
//   /api/audit/*  → finaudit. Stateless request/response. No jobs, no
//                   streaming, nothing shared between two requests.
//
// Sharing one route would mean sharing one API_BASE, which would mean the
// stateless service lives wherever the stateful one lives — quietly deciding
// a hosting question that is still open.
//
// Required Pages secrets (never commit them):
//   AUDIT_API_BASE        — origin of the finaudit service, no trailing slash
//   AUDIT_API_TOKEN       — the service's own token (FINAUDIT_API_TOKEN over there)
//   AUDIT_PLATFORM_TOKEN  — OPTIONAL. The hosting platform's own gate token.
//
// Why two tokens and two headers:
//
// The service is hosted on a *private* Hugging Face Space, and the platform's
// own gate reads `Authorization: Bearer <hf_token>`. Two tokens cannot share
// one header, so the service reads its own from `X-Finaudit-Token` and leaves
// `Authorization` to the platform. When AUDIT_PLATFORM_TOKEN is unset (public
// Space, or a host with no gate of its own) we send our token on both headers,
// so the same Function works either way.
//
// Neither token ever reaches the browser.

interface Env {
  AUDIT_API_BASE: string;
  AUDIT_API_TOKEN: string;
  AUDIT_PLATFORM_TOKEN?: string;
}

interface PagesContext {
  request: Request;
  env: Env;
  params: { path: string[] };
}

const HOP_BY_HOP = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailers",
  "transfer-encoding",
  "upgrade",
]);

// Only what the service actually exposes. An allowlist rather than a
// pass-through: this proxy carries a bearer token, so anything it forwards is
// forwarded *as an authenticated caller*. A catch-all would hand that
// authority to any path someone can put in a URL.
const ALLOWED = new Set(["coverage", "answer"]);

export const onRequest = async (ctx: PagesContext): Promise<Response> => {
  const { request, env, params } = ctx;

  if (!env.AUDIT_API_BASE || !env.AUDIT_API_TOKEN) {
    return json(500, {
      detail: "proxy misconfigured: AUDIT_API_BASE / AUDIT_API_TOKEN missing",
    });
  }

  const segments = params.path ?? [];
  if (segments.length !== 1 || !ALLOWED.has(segments[0])) {
    return json(404, { detail: "只有 GET /coverage 与 POST /answer" });
  }
  if (request.method !== "GET" && request.method !== "POST") {
    return json(405, { detail: "只接受 GET 与 POST" });
  }

  const url = new URL(request.url);
  const upstreamUrl = `${env.AUDIT_API_BASE.replace(/\/$/, "")}/${segments[0]}${url.search}`;

  const fwdHeaders = new Headers();
  for (const [k, v] of request.headers.entries()) {
    const key = k.toLowerCase();
    if (HOP_BY_HOP.has(key)) continue;
    // Strip anything a caller might use to impersonate the proxy's own auth.
    if (key === "host" || key === "cookie") continue;
    if (key === "authorization" || key === "x-finaudit-token") continue;
    fwdHeaders.set(k, v);
  }
  // Our own token always goes on our own header.
  fwdHeaders.set("X-Finaudit-Token", env.AUDIT_API_TOKEN);
  // `Authorization` belongs to the platform gate when there is one; otherwise
  // it carries our token too, for a host that only understands bearer auth.
  fwdHeaders.set(
    "Authorization",
    `Bearer ${env.AUDIT_PLATFORM_TOKEN || env.AUDIT_API_TOKEN}`,
  );

  let upstream: Response;
  try {
    upstream = await fetch(upstreamUrl, {
      method: request.method,
      headers: fwdHeaders,
      body: request.method === "GET" ? undefined : request.body,
      // @ts-expect-error — Cloudflare Workers fetch supports this option.
      duplex: "half",
    });
  } catch (err) {
    // The upstream being unreachable is a transport failure, and it must not
    // be dressed up as an answer. The page distinguishes "couldn't reach the
    // service" from "the service declined to answer"; that distinction only
    // survives if this layer keeps it too.
    return json(502, {
      detail: `连不上问答服务：${err instanceof Error ? err.message : String(err)}`,
    });
  }

  const respHeaders = new Headers();
  const ct = upstream.headers.get("content-type");
  respHeaders.set("Content-Type", ct ?? "application/json; charset=utf-8");
  // Answers are computed per request from versioned definitions; a cached one
  // could show a figure produced by a definition version the page no longer
  // names. Cheap to recompute, expensive to be wrong about.
  respHeaders.set("Cache-Control", "no-store");

  return new Response(upstream.body, {
    status: upstream.status,
    statusText: upstream.statusText,
    headers: respHeaders,
  });
};

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8" },
  });
}
