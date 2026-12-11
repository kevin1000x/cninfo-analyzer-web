import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { CheckView } from "@/CheckView";
import { AskForm } from "./AskForm";
import { CoveragePanel } from "./CoveragePanel";

const ignore = () => {};

function form(value: string, busy = false) {
  return renderToStaticMarkup(
    <AskForm
      value={value}
      onChange={ignore}
      onSubmit={ignore}
      busy={busy}
      maxBytes={8}
    />,
  );
}

describe("audit input", () => {
  it("keeps the scope ahead of the input and offers a retry on failure", () => {
    const loading = renderToStaticMarkup(<CheckView />);
    expect(loading).toContain("正在读取覆盖清单");
    expect(loading).not.toContain("<textarea");
    const error = renderToStaticMarkup(
      <CoveragePanel coverage={null} error="断线" onPick={ignore} onRetry={ignore} />,
    );
    expect(error).toContain("重新加载");
  });

  it("preserves the notice and hides accidentally supplied fixture names", () => {
    const root = renderToStaticMarkup(
      <CoveragePanel
        coverage={{
          notice: "范围有限。\n仅公开数据。",
          rows: [
            { nature: "real", short_name: "贵州茅台", fixture_id: "real", stock_code: "600519", fiscal_year: 2023 },
            { nature: "synthetic", short_name: "虚构简称", fixture_id: "fixture", stock_code: "900001", fiscal_year: 2023 },
          ],
          counts: { real: 1, synthetic: 1, total: 2 },
        }}
        error={null}
        onPick={ignore}
      />,
    );
    expect(root).toContain("范围有限。\n仅公开数据。");
    expect(root).toContain("贵州茅台");
    expect(root).toContain("900001");
    expect(root).toContain("<summary");
    expect(root).toContain("不是真实公司");
    expect(root).toContain("border-dashed");
    expect(root).not.toContain("虚构简称");
  });

  it("shows UTF-8 bytes even below the limit, without truncating pasted input", () => {
    expect(form("年a")).toContain("4 / 8 字节");
    expect(form("年💡a")).toContain('aria-invalid="false"');
    const overflow = form("年💡ab");
    expect(overflow).toContain("年💡ab");
    expect(overflow).toContain('aria-invalid="true"');
    expect(overflow).toContain("9 / 8 字节");
    expect(overflow).not.toMatch(/maxlength/i);
  });

  it("only locks the submit button during a check", () => {
    const pending = form("年", true);
    expect(pending).not.toMatch(/<textarea[^>]*\sdisabled=/);
    expect(pending).toMatch(/<button[^>]*type="submit"[^>]*\sdisabled=/);
    expect(pending).toContain("清空");
    expect(form("")).not.toMatch(/<button[^>]*type="submit"[^>]*\sdisabled=/);
  });
});
