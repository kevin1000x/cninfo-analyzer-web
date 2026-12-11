import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { Answer, Claim, VerifyResponse } from "@/lib/auditApi";
import { compareDigest } from "@/lib/pdfDigest";
import { PdfDigestCheck } from "./PdfDigestCheck";

const pdf = "ab".repeat(32);
const extract = "cd".repeat(32);
const execution = "ef".repeat(32);

function answer(code = "600519", year = 2023, digest = pdf): Answer {
  return {
    question: "", question_sha256: "", metric_id: null, metric_version: null,
    entity: code, period: year, value: "0.5", refused: false, refusal: null,
    flags: [], deferred_flags: [], gate: null,
    evidence: {
      data_source: `annual-report:${code} · ${year} 年年度报告（年报 PDF SHA-256 ${digest.slice(0, 16)}…；抽取结果文件 SHA-256 ${extract.slice(0, 16)}…）`,
      source_pdf_sha256: digest, extraction_sha256: extract, execution_hash: execution,
    },
  };
}

function page({ evidence: ev }: Answer) {
  return [ev.data_source, ev.execution_hash, ev.source_pdf_sha256, ev.extraction_sha256].join("\n");
}

function question(a = answer()): VerifyResponse {
  return {
    page: page(a),
    report: {
      text: "问句", read_as: "QUESTION", claims: [], answer: a,
      counts: { CONSISTENT: 0, INCONSISTENT: 0, AMBIGUOUS_BASIS: 0, NOT_COVERED: 0, NOT_CHECKABLE: 0 },
    },
  };
}

function statement(...answers: Answer[]): VerifyResponse {
  const evidence = answers.map(page);
  const claims: Claim[] = answers.map(a => ({
    text: "声明", verdict: "CONSISTENT", verdict_meaning: "", asked: null,
    stated_value: null, stated_text: null, reason: "", inherited: null, answer: a,
  }));
  return {
    page: evidence.join("\n"), evidence,
    report: {
      ...question().report, read_as: "STATEMENT", claims, answer: null,
      counts: { ...question().report.counts, CONSISTENT: claims.length },
    },
  };
}

function render(result: VerifyResponse) {
  return renderToStaticMarkup(<PdfDigestCheck result={result} />);
}

describe("PdfDigestCheck", () => {
  it("offers a collapsed local check for a question without a form or file field", () => {
    const html = render(question());
    expect(html).toContain("<details");
    expect(html).not.toMatch(/<details[^>]* open|<form|type="file"|文件指纹相同/);
    expect(html).toContain("sha256sum");
    expect(html).toContain("600519 · 2023");
    expect(html).toContain(pdf);
    expect(html).not.toContain(extract);
  });

  it("deduplicates repeated claims and excludes ambiguous stock-years", () => {
    const a = answer();
    const b = answer("000651", 2022, "2".repeat(64));
    const html = render(statement(a, b, answer("600519", 2023, pdf.toUpperCase())));
    expect(html.match(/<input/g)).toHaveLength(2);
    expect(html).toContain("000651 · 2022");
    const conflict = render(statement(a, b, answer("600519", 2023, "3".repeat(64)), a));
    expect(conflict).not.toContain("600519");
    expect(conflict).toContain("000651");
  });

  it("accepts an unabridged page without a source preview, never a contradictory preview", () => {
    const a = answer();
    a.evidence.data_source = "annual-report:600519 · 2023 年年度报告";
    expect(render(question(a))).toContain(pdf);
    a.evidence.data_source += "（年报 PDF SHA-256 ffffffffffffffff…）";
    expect(render(question(a))).toBe("");
  });

  it("requires standalone digests and a six-digit stock code in the original source", () => {
    const a = answer();
    const q = question(a);
    for (const digest of [pdf, extract, execution]) {
      for (const longer of ["A" + digest, digest + "0"]) {
        expect(render({ ...q, page: q.page.replace(digest, longer) })).toBe("");
      }
    }
    a.evidence.data_source = a.evidence.data_source!.replace("600519", "1600519");
    expect(render(question(a))).toBe("");
  });

  it("rejects a PDF digest copied from execution or extraction even if the preview agrees", () => {
    for (const digest of [execution, extract]) {
      expect(render(question(answer("600519", 2023, digest.toUpperCase())))).toBe("");
    }
  });

  it("does not infer a PDF from a sample, other hashes, bad metadata or missing anchors", () => {
    const a = answer();
    for (const fields of [
      { source_pdf_sha256: undefined }, { source_pdf_sha256: extract },
      { source_pdf_sha256: "z".repeat(64) }, { source_pdf_sha256: pdf.slice(0, 16) },
      { data_source: "fixture:600519" }, { data_source: null },
    ]) {
      expect(render(question({ ...a, evidence: { ...a.evidence, ...fields } }))).toBe("");
    }
    expect(render(question({ ...a, period: 2024 }))).toBe("");
    for (const missing of [pdf, execution, extract, a.evidence.data_source!]) {
      const q = question(a);
      expect(render({ ...q, page: q.page.replace(missing, "") })).toBe("");
    }
  });

  it("requires the original evidence for the corresponding claim", () => {
    const result = statement(answer(), answer("000651", 2022, "2".repeat(64)));
    expect(render({ ...result, evidence: undefined })).toBe("");
    expect(render({ ...result, evidence: result.evidence!.toReversed() })).toBe("");
    expect(render({ ...result, page: "其他报告" })).toBe("");
  });

  it("compares only complete hex digests, ignoring case and outer whitespace", () => {
    expect(compareDigest(" ", pdf)).toBe("idle");
    expect(compareDigest(" " + pdf.toUpperCase() + "\n", pdf)).toBe("match");
    expect(compareDigest(extract, pdf)).toBe("different");
    for (const value of [pdf.slice(1), pdf + "0", pdf + "  report.pdf", "g".repeat(64)]) {
      expect(compareDigest(value, pdf)).toBe("invalid");
    }
  });
});
