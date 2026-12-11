import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { onRequest } from "../../functions/api/audit/[[path]]";

const env = {
  AUDIT_API_BASE: "https://upstream.invalid/audit/",
  AUDIT_API_TOKEN: "service-secret",
};
const upstream = vi.fn<typeof fetch>();

function contextFor(path: string, init: RequestInit, config = env) {
  // Node requires duplex for the incoming stream. Workers supplies that request.
  const options = { ...init, duplex: "half" };
  return {
    request: new Request("https://pages.invalid/api/audit/" + path, options),
    params: { path: path.split("/") },
    env: config,
  };
}

function call(path: string, init: RequestInit, config = env) {
  return onRequest(contextFor(path, init, config));
}

function post(body: BodyInit | null, headers: Record<string, string> = {}) {
  return { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body };
}

async function expectError(response: Response, status: number) {
  expect(response.status).toBe(status);
  expect(response.headers.get("Content-Type")).toMatch(/^application\/json/);
  expect(response.headers.get("Cache-Control")).toBe("no-store");
  const body = await response.json();
  expect(body.detail).toEqual(expect.any(String));
  expect(JSON.stringify(body)).not.toMatch(/secret|upstream\.invalid|<html>/);
}

describe("Pages audit proxy", () => {
  beforeEach(() => {
    upstream.mockReset().mockImplementation(async () => Response.json({ page: "服务端原文\n" }));
    vi.stubGlobal("fetch", upstream);
  });
  afterEach(() => vi.unstubAllGlobals());

  it("turns a chunked, split UTF-8 request into fixed-length bytes with separate tokens", async () => {
    const bytes = new TextEncoder().encode('{"text":"茅台\\n2023 年"}');
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(bytes.slice(0, 10));
        controller.enqueue(bytes.slice(10));
        controller.close();
      },
    });
    const config = { ...env, AUDIT_PLATFORM_TOKEN: "platform-secret" };
    const result = await call("verify", post(stream, {
      "Content-Type": "application/json; charset=utf-8",
      "Transfer-Encoding": "chunked",
      Cookie: "session=private",
      Authorization: "Bearer client",
      "X-Finaudit-Token": "client",
    }), config);
    expect(result.status).toBe(200);
    expect(result.headers.get("Cache-Control")).toBe("no-store");
    expect(await result.json()).toEqual({ page: "服务端原文\n" });
    const [url, init] = upstream.mock.calls[0];
    expect(url).toBe("https://upstream.invalid/audit/verify");
    expect(init?.method).toBe("POST");
    expect(init?.body).toEqual(bytes);
    expect(init?.redirect).toBe("manual");
    const headers = new Headers(init?.headers);
    expect(headers.get("authorization")).toBe("Bearer platform-secret");
    expect(headers.get("x-finaudit-token")).toBe("service-secret");
    expect(headers.has("cookie")).toBe(false);
    expect(headers.has("transfer-encoding")).toBe(false);
  });

  it("uses the service token on both headers for a public host and sends no GET body", async () => {
    upstream.mockResolvedValueOnce(Response.json({ rows: [], notice: "暂无数据" }));
    const result = await call("coverage", { method: "GET" });
    expect(await result.json()).toEqual({ rows: [], notice: "暂无数据" });
    const [url, init] = upstream.mock.calls[0];
    expect(url).toBe("https://upstream.invalid/audit/coverage");
    expect(init?.body).toBeUndefined();
    const headers = new Headers(init?.headers);
    expect(headers.get("authorization")).toBe("Bearer service-secret");
    expect(headers.get("x-finaudit-token")).toBe("service-secret");
  });

  it.each([
    ["verify", "GET", 405], ["answer", "GET", 405], ["coverage", "POST", 405],
    ["coverage", "DELETE", 405], ["verify/extra", "POST", 404], ["other", "GET", 404],
  ] as const)("stops %s %s before attaching credentials", async (path, method, status) => {
    await expectError(await call(path, { method }), status);
    expect(upstream).not.toHaveBeenCalled();
  });

  it.each([
    ["answer", 12128, '{"question":"\\u0061"}'],
    ["verify", 48128, '{"text":"\\u0061"}'],
  ] as const)("accepts the Python wire limit for %s and stops reading at the first excess byte", async (path, limit, sample) => {
    const text = sample.padEnd(limit);
    expect((await call(path, post(text, { "Content-Length": String(limit) }))).status).toBe(200);
    const forwarded = upstream.mock.calls[0][1]?.body;
    expect(forwarded).toBeInstanceOf(Uint8Array);
    expect(new TextDecoder().decode(forwarded as Uint8Array)).toBe(text);
    const cancel = vi.fn();
    const tooLong = new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array(limit));
        controller.enqueue(new Uint8Array(1));
        // Keep the stream open. The proxy must reject before EOF.
      },
      cancel,
    });
    await expectError(await call(path, post(tooLong)), 413);
    expect(cancel).toHaveBeenCalled();
    expect(upstream).toHaveBeenCalledTimes(1);
  });

  it.each([
    [post(null), 400], [post(""), 400], [post("{}", { "Content-Length": "3" }), 400],
    [post("{}", { "Content-Length": "-1" }), 400], [post("{}", { "Content-Length": "12129" }), 413],
    [post("{}", { "Content-Type": "text/plain" }), 415],
  ] as const)("rejects invalid input without calling the service (%#)", async (init, status) => {
    await expectError(await call("answer", init), status);
    expect(upstream).not.toHaveBeenCalled();
  });

  it("handles request stream errors without echoing private details", async () => {
    const broken = new ReadableStream({ start(controller) { controller.error(new Error("secret")); } });
    await expectError(await call("verify", post(broken)), 400);
    expect(upstream).not.toHaveBeenCalled();
  });

  it("never forwards the remainder of a stream already read by middleware", async () => {
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array([32]));
        controller.enqueue(new TextEncoder().encode('{"text":"后半段"}'));
        controller.close();
      },
    });
    const context = contextFor("verify", post(stream));
    const reader = context.request.body!.getReader();
    await expectError(await onRequest(context), 400);
    await reader.read();
    reader.releaseLock();
    await expectError(await onRequest(context), 400);
    expect(upstream).not.toHaveBeenCalled();
  });

  it("keeps upstream validation errors separate from successful answers", async () => {
    upstream.mockResolvedValueOnce(Response.json({ detail: "text 太长" }, { status: 400 }));
    const result = await call("verify", post('{"text":"abc"}'));
    expect(result.status).toBe(400);
    expect(await result.json()).toEqual({ detail: "text 太长" });
  });

  it.each([
    Response.redirect("https://upstream.invalid/login"),
    new Response("<html>secret</html>", { headers: { "Content-Type": "text/html" } }),
    new Response("<html>secret</html>", { headers: { "Content-Type": "application/json" } }),
  ])("rejects redirects and non-JSON upstream bodies (%#)", async (response) => {
    upstream.mockResolvedValueOnce(response);
    await expectError(await call("coverage", {}), 502);
  });

  it("hides fetch exceptions and configuration details", async () => {
    await expectError(await call("coverage", {}, { ...env, AUDIT_API_TOKEN: "" }), 500);
    expect(upstream).not.toHaveBeenCalled();
    upstream.mockRejectedValueOnce(new Error("secret at upstream.invalid"));
    await expectError(await call("coverage", {}), 502);
  });

  it("does not return private upstream server error details or headers", async () => {
    upstream.mockResolvedValueOnce(Response.json({ detail: "service-secret" }, {
      status: 503, headers: { "Set-Cookie": "unexpected=secret" },
    }));
    const result = await call("coverage", {});
    await expectError(result, 503);
    expect(result.headers.has("Set-Cookie")).toBe(false);
  });
});
