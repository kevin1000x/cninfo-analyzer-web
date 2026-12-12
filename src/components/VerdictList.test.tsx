import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { Claim, VerifyReport } from "@/lib/auditApi";
import { VerdictList } from "./VerdictList";

function claim(verdict: Claim["verdict"], source?: string): Claim {
  return {
    verdict,
    text: "原声明",
    verdict_meaning: "",
    reason: "服务端理由",
    asked: null,
    stated_text: null,
    stated_value: null,
    inherited: source ? "主体 600519 承自前一句" : null,
    answer: source ? {
      question: "", question_sha256: "", metric_id: null, metric_version: null,
      entity: "600519", period: 2023, value: null, refused: false, refusal: null,
      flags: [], deferred_flags: [], evidence: { data_source: source }, gate: null,
    } : null,
  };
}

const report: VerifyReport = {
  text: "",
  read_as: "STATEMENT",
  claims: [
    claim("NOT_CHECKABLE"),
    claim("CONSISTENT", "annual-report:600519_2023"),
    claim("INCONSISTENT", "fixture:synthetic-01"),
  ],
  counts: {
    CONSISTENT: 1, INCONSISTENT: 1, AMBIGUOUS_BASIS: 0,
    NOT_COVERED: 0, NOT_CHECKABLE: 1,
  },
  answer: null,
};

function render(evidence?: (string | null)[]) {
  return renderToStaticMarkup(<VerdictList report={report} evidence={evidence} />);
}

describe("VerdictList", () => {
  it("offers all five filters and the selected total, even with zero counts", () => {
    const html = render();
    expect(html.match(/<button /g)).toHaveLength(6);
    expect(html.match(/aria-pressed="true"/g)).toHaveLength(1);
    expect(html.match(/disabled=""/g)).toHaveLength(2);
    expect(html).toContain("口径未声明");
    expect(html).toContain("核不了");
    expect(html).toContain("主体 600519 承自前一句");
  });

  it("offers local search only when the original report exceeds one page", () => {
    for (const length of [1, 24, 25, 4000]) {
      const claims = Array.from({ length }, () => claim("NOT_CHECKABLE"));
      const html = renderToStaticMarkup(<VerdictList report={{ ...report, claims }} />);
      expect(html.includes("查找声明原文")).toBe(length > 24);
      expect(html.match(/<li /g)).toHaveLength(Math.min(length, 24));
    }
  });

  it("keeps source and escaped evidence with their original claim numbers", () => {
    const rows = render([null, "条目二\n   缩进", "<b>条目三</b>"]).split("<li ");
    expect(rows[1]).not.toContain("完整报告");
    expect(rows[2]).toContain("条目二\n   缩进");
    expect(rows[2]).not.toContain("合成样例");
    expect(rows[3]).toContain('value="3"');
    expect(rows[3]).toContain("合成样例");
    expect(rows[3]).toContain("<summary");
    expect(rows[3]).toContain("&lt;b&gt;条目三&lt;/b&gt;");
    expect(rows[3]).not.toContain("条目二");
  });

  it("offers a keyboard copy button inside each available evidence disclosure", () => {
    const snippet = "  引文\n      " + "长".repeat(1500) + "  ";
    const rows = render([null, "第二条证据", snippet]).split("<li ");
    expect(rows[1]).not.toContain("复制");
    for (const i of [2, 3]) {
      expect(rows[i]).toMatch(new RegExp(
        `<details[^>]*>.*</summary>.*<button[^>]*type="button"[^>]*>复制第 ${i} 条证据</button>.*</details>`, "s",
      ));
    }
    expect(rows[3]).toContain(`>${snippet}</pre>`);
  });

  it("does not promise a full-report evidence page for a claim past the cap", () => {
    const pastCap = { ...report, claims: [claim("NOT_COVERED")] };
    const html = renderToStaticMarkup(<VerdictList report={pastCap} evidence={[null]} />);
    expect(html).toContain("服务端理由");
    expect(html).not.toContain("完整报告");
  });

  it("points to the full report without guessing missing evidence positions", () => {
    for (const evidence of [
      undefined,
      ["错位"],
      [null, null, ""],
      [null, "   ", null],
      "错位字" as unknown as string[],
    ]) {
      const html = render(evidence);
      expect(html).not.toContain("错位");
      expect(html).not.toContain("<details");
      expect(html).not.toContain("复制");
      expect(html.match(/完整报告/g)).toHaveLength(2);
      expect(html).not.toContain("证据未返回");
      expect(html).toContain("无法核对这条声明的证据");
    }
  });
});
