// Same-origin proxy for the finaudit answering service.
//
// A SECOND backend, deliberately on its own route and its own secrets.
// Do not fold it into functions/api/proxy/[[path]].ts:
//
//   /api/proxy/*  → cninfo FastAPI. Stateful job runner, one job at a time,
//                   429 on concurrency, SSE streaming.
//   /api/audit/*  → finaudit. Stateless request/response with optional
//                   verification progress. No jobs or cross-request state.
//
// As of 2026-09-08 both happen to run in the same container: Hugging Face
// stopped issuing new Docker Spaces to free accounts, and that Space predates
// the change, so finaudit is mounted into it at /audit/*. That is a hosting
// accident, not a merge — separate tokens, separate failure modes, separate
// error handling below. Keeping the routes apart is what lets either one move
// to its own origin later by changing one variable instead of this file.
//
// Required Pages secrets (never commit them):
//   AUDIT_API_BASE        — origin (and path prefix) of the finaudit service,
//                           no trailing slash. Today:
//                           https://rgt07-cninfo-financial-analyzer.hf.space/audit
//   AUDIT_API_TOKEN       — the service's own token (FINAUDIT_API_TOKEN over there)
//   AUDIT_PLATFORM_TOKEN  — OPTIONAL. The hosting platform's own gate token.
//
// Why two tokens and two headers:
//
// The Space is public, so today there is no platform gate and AUDIT_PLATFORM_TOKEN
// is unset — we send our own token on both headers and the service reads it from
// `X-Finaudit-Token`. The split exists for the other case: a *private* Space
// gates on `Authorization: Bearer <hf_token>`, and two tokens cannot share one
// header. Keeping them apart now means that switch is a variable, not a code
// change, on the day it is needed.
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

// Match service.api's wire limits. JSON escaping can cost six bytes per
// character. The service still checks the decoded question / text itself.
const routes = new Map([
  ["coverage", { method: "GET", limit: 0 }],
  ["answer", { method: "POST", limit: 6 * 2000 + 128 }],
  ["verify", { method: "POST", limit: 6 * 8000 + 128 }],
]);

const ndjson = "application/x-ndjson";

function mediaType(headers: Headers) {
  return headers.get("Content-Type")?.split(";", 1)[0].trim().toLowerCase();
}

// Workers derives Content-Length from fixed-size bytes. Forwarding a stream
// can send chunked data, which the Python HTTP handler cannot read.
async function readPost(request: Request, limit: number): Promise<Uint8Array<ArrayBuffer> | Response> {
  if (mediaType(request.headers) !== "application/json") return json(415, { detail: "只接收 JSON 请求。" });
  const declared = request.headers.get("Content-Length");
  const tooLarge = () => json(413, { detail: `请求体超过 ${limit} 字节。` });
  if (declared !== null) {
    if (!/^\d+$/.test(declared)) return json(400, { detail: "请求体长度无效。" });
    if (Number(declared) > limit) return tooLarge();
  }
  if (!request.body) return json(400, { detail: "请求体不能为空。" });
  if (request.body.locked || request.bodyUsed) {
    return json(400, { detail: "无法读取完整请求体。" });
  }

  const bytes = new Uint8Array(limit);
  let length = 0;
  const reader = request.body.getReader();
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (length + value.byteLength > limit) {
        void reader.cancel().catch(() => {});
        return tooLarge();
      }
      bytes.set(value, length);
      length += value.byteLength;
    }
  } catch {
    return json(400, { detail: "读取请求体失败。" });
  } finally {
    reader.releaseLock();
  }
  if (!length || (declared !== null && length !== Number(declared))) {
    return json(400, { detail: "请求体为空或长度不符。" });
  }
  // Preserve UTF-8 and duplicate keys for the service's strict JSON parser.
  return bytes.subarray(0, length);
}

export const onRequest = async (ctx: PagesContext): Promise<Response> => {
  const { request, env, params } = ctx;

  if (!env.AUDIT_API_BASE || !env.AUDIT_API_TOKEN) {
    return json(500, { detail: "核查服务配置不完整。" });
  }

  const segments = params.path ?? [];
  const route = segments.length === 1 ? routes.get(segments[0]) : undefined;
  if (!route) {
    return json(404, {
      detail: "只有 GET /coverage、POST /verify 与 POST /answer",
    });
  }
  if (request.method !== route.method) {
    const response = json(405, { detail: `只接受 ${route.method} 请求。` });
    response.headers.set("Allow", route.method);
    return response;
  }

  const body = route.method === "POST" ? await readPost(request, route.limit) : undefined;
  if (body instanceof Response) return body;

  const upstreamUrl = `${env.AUDIT_API_BASE.replace(/\/$/, "")}/${segments[0]}${new URL(request.url).search}`;
  try {
    const progress = segments[0] === "verify" && request.headers.get("Accept")?.toLowerCase() === ndjson;
    // Deliberately omit client credentials, cookies and transport headers.
    const headers = new Headers({
      "Accept": progress ? ndjson : "application/json",
      "X-Finaudit-Token": env.AUDIT_API_TOKEN,
      "Authorization": `Bearer ${env.AUDIT_PLATFORM_TOKEN || env.AUDIT_API_TOKEN}`,
    });
    if (body) headers.set("Content-Type", "application/json");
    const upstream = await fetch(upstreamUrl, {
      method: request.method,
      headers,
      body,
      redirect: "manual",
      signal: request.signal,
    });
    // Forward progress as it arrives. Older services can
    // return JSON to the same request, including ordinary validation errors.
    const type = mediaType(upstream.headers);
    if (progress && upstream.status === 200 && type === ndjson && upstream.body) {
      return new Response(upstream.body, {
        headers: {
          "Content-Type": ndjson + "; charset=utf-8",
          "Cache-Control": "no-store, no-transform",
          "X-Content-Type-Options": "nosniff",
        },
      });
    }
    // Only 200 delivers a complete answer. Keep JSON validation errors intact.
    const clientError = upstream.status >= 400 && upstream.status < 500;
    if ((upstream.status !== 200 && !clientError) || type !== "application/json") {
      // A refused stream can still be open. Release it without reading its private body.
      void upstream.body?.cancel().catch(() => {});
      if (upstream.status >= 500) {
        return json(upstream.status, { detail: "核查服务暂时不可用。" });
      }
      return json(502, { detail: "核查服务未返回有效的 JSON 响应。" });
    }
    const data = await upstream.json();
    if (!data || typeof data !== "object" || Array.isArray(data)) {
      return json(502, { detail: "核查服务未返回有效的 JSON 响应。" });
    }
    return json(upstream.status, data);
  } catch {
    return json(502, { detail: "未能取得核查服务的有效响应。" });
  }
};

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
