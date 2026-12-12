import { afterEach, expect, it, vi } from "vitest";
import { getMetricExplanation } from "./auditApi";

const metric = { id: "gross_profit_margin", name: "毛利率", version: 2, aliases: ["销售毛利率"] };
const page = "毛利率    gross_profit_margin    版本 2\n也叫：销售毛利率\n这是什么\n    公式\n系统实际执行的表达式\n    表达式";
const page_sha256 = "b0d1054848e0a4cb432c8828351906a87dd4bd474213f248f194a02fb6ab2c56";

afterEach(() => vi.unstubAllGlobals());

it("requests one catalog ID and returns the full text unmodified", async () => {
  const fetch = vi.fn(async () => Response.json({ ...metric, page, page_sha256 }));
  vi.stubGlobal("fetch", fetch);
  expect(await getMetricExplanation(metric)).toBe(page);
  expect(fetch).toHaveBeenCalledExactlyOnceWith(
    "/api/audit/coverage?metric=gross_profit_margin", expect.objectContaining({signal: expect.any(AbortSignal)}),
  );
});

it.each([
  {id: "other"}, {version: 1}, {name: "其他"}, {aliases: ["其他"]}, {aliases: []},
  {page: ""}, {page: page.replace("版本 2", "版本 23")},
  {page: page.replace("毛利率", "流动比率")}, {page: page.split("系统实际")[0]},
  {page: page.replace("公式", "另一项")}, {page: page.replace("销售毛利率", "流动比率")},
  {page: page.slice(0, -7)}, {page_sha256: undefined}, {page_sha256: "0".repeat(64)},
])("does not present an incomplete or mismatched definition (%j)", async change => {
  vi.stubGlobal("fetch", async () => Response.json({ ...metric, page, page_sha256, ...change }));
  await expect(getMetricExplanation(metric)).rejects.toMatchObject({status: 502});
});

it("rejects a valid JSON body bearing a partial status", async () => {
  vi.stubGlobal("fetch", async () => Response.json({ ...metric, page, page_sha256 }, { status: 206 }));
  await expect(getMetricExplanation(metric)).rejects.toMatchObject({status: 502});
});

it("cancels body reads and ignores a response after changing the selection", async () => {
  const controller = new AbortController();
  const cancel = vi.fn();
  let stream!: ReadableStreamDefaultController<Uint8Array>;
  vi.stubGlobal("fetch", async () => new Response(new ReadableStream({start(c) { stream = c; }, cancel})));
  const request = getMetricExplanation(metric, controller.signal);
  await Promise.resolve();
  controller.abort();
  if (!cancel.mock.calls.length) {
    stream.enqueue(new TextEncoder().encode(JSON.stringify({...metric, page, page_sha256})));
    stream.close();
  }
  await expect(request).rejects.toMatchObject({ name: "AbortError" });
  expect(cancel).toHaveBeenCalledTimes(1);
});

it("refrains from requesting untrusted strings as IDs", async () => {
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  for (const id of ["", "../item", "bad&x=1", "x".repeat(129)]) {
    await expect(getMetricExplanation({ ...metric, id })).rejects.toMatchObject({status: 502});
  }
  expect(fetch).not.toHaveBeenCalled();
});
