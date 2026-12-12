import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DownloadReportButton } from "./DownloadReportButton";
import { downloadReport } from "./downloadReport";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function browser() {
  vi.useFakeTimers();
  const anchor = { download: "", href: "", click: vi.fn(), remove: vi.fn() };
  const create = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:local");
  const revoke = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  vi.stubGlobal("document", {
    createElement: () => anchor,
    body: { append: vi.fn() },
  });
  return { anchor, create, revoke, fetch };
}

describe("核查报告本地下载", () => {
  it("renders a keyboard button without embedding or preparing the report", () => {
    const create = vi.spyOn(URL, "createObjectURL");
    const html = renderToStaticMarkup(<DownloadReportButton page="敏感内容" />);
    expect(html).toMatch(/<button[^>]*type="button"[^>]*>下载完整报告/);
    expect(html).not.toContain("敏感内容");
    expect(create).not.toHaveBeenCalled();
  });

  it("preserves all report bytes and releases the opaque URL after the click", async () => {
    const { anchor, create, revoke, fetch } = browser();
    const page = "  财报📄\r\n\t末位 0.12345678910111213\n<script>\n".repeat(4000);
    expect(downloadReport(page)).toBe(true);
    expect(create).toHaveBeenCalledTimes(1);
    const blob = create.mock.calls[0][0] as Blob;
    expect(blob.type).toBe("text/plain;charset=utf-8");
    expect(await blob.arrayBuffer()).toEqual(new TextEncoder().encode(page).buffer);
    expect(anchor.download).toBe("finaudit-report.txt");
    expect(anchor.href).toBe("blob:local");
    expect(anchor.click).toHaveBeenCalledOnce();
    expect(anchor.remove).toHaveBeenCalledOnce();
    expect(fetch).not.toHaveBeenCalled();
    expect(revoke).not.toHaveBeenCalled();
    vi.runAllTimers();
    expect(revoke).toHaveBeenCalledExactlyOnceWith("blob:local");
  });

  it("returns failure and cleans up if the click is blocked", () => {
    const { anchor, revoke } = browser();
    anchor.click.mockImplementation(() => { throw new Error("blocked"); });
    expect(downloadReport("报告")).toBe(false);
    expect(anchor.remove).toHaveBeenCalledOnce();
    vi.runAllTimers();
    expect(revoke).toHaveBeenCalledExactlyOnceWith("blob:local");
  });

  it("does not navigate if downloads are unsupported", () => {
    const { anchor, create } = browser();
    Reflect.deleteProperty(anchor, "download");
    expect(downloadReport("报告")).toBe(false);
    expect(anchor.click).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
  });

  it("does not silently substitute characters that cannot round-trip as UTF-8", () => {
    const { create } = browser();
    expect(downloadReport("字段\ud800")).toBe(false);
    expect(create).not.toHaveBeenCalled();
  });

  it("does not allocate a local URL that cannot be released", () => {
    const { create } = browser();
    vi.stubGlobal("URL", { createObjectURL: create });
    expect(downloadReport("报告")).toBe(false);
    expect(create).not.toHaveBeenCalled();
  });

  it("returns failure when local URLs cannot be created", () => {
    const { anchor, create } = browser();
    create.mockImplementation(() => { throw new Error("blocked"); });
    expect(downloadReport("报告")).toBe(false);
    expect(anchor.click).not.toHaveBeenCalled();
  });
});
