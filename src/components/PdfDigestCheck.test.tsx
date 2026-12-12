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

const moutai = "2125ff97a452ea79b0d784e2432f7d224b6aecc330b644b593477d69e22f4ed1";
const wanhua = "87411c60fd8471d7b9cdfe4a0f127c660622634e34905d21ad5e1c539a682d12";
const moutaiUrl = "https://static.cninfo.com.cn/finalpage/2024-04-03/1219506510.PDF";
const wanhuaUrl = "https://static.cninfo.com.cn/finalpage/2020-03-31/1207432775.PDF";

function hrefs(html: string) {
  return Array.from(html.matchAll(/href="([^"]+)"/g), match => match[1]);
}

describe("CNINFO originals", () => {
  it("links only fixed originals in new tabs without sending a referrer", () => {
    const a = {
      ...answer("600309", 2019, wanhua),
      url: "https://example.org/untrusted",
      provenance: { assets: { page: 72, url: "https://example.org/override" } },
      flag_inputs: { restated: { current: { page: 6 }, previous: { page: 72 } } },
    };
    const q = question(a);
    q.page += "\n        年报第 72 页\n        年报第 6 页";
    const html = render(q);
    expect(hrefs(html)).toEqual([wanhuaUrl, wanhuaUrl + "#page=6", wanhuaUrl + "#page=72"]);
    expect(html).toContain("在巨潮查看原件");
    expect(html).toContain("跳页");
    expect(html).not.toMatch(/example\.org|<link|<iframe|<embed|<object|<img/);
    for (const [anchor] of html.matchAll(/<a [^>]+>/g)) {
      expect(anchor).toContain('target="_blank"');
      expect(anchor).toContain('rel="noopener noreferrer"');
      expect(anchor.toLowerCase()).toContain('referrerpolicy="no-referrer"');
    }
  });

  it("requires the exact stock, year, full digest and all original evidence checks", () => {
    const a = answer("600519", 2023, moutai);
    expect(hrefs(render(question(a)))).toEqual([moutaiUrl]);
    for (const unknown of [
      answer("600519", 2022, moutai), answer("600309", 2023, moutai),
      answer("600519", 2023, wanhua), answer("600519", 2023, moutai.slice(0, 63) + "2"),
    ]) {
      const html = render(question(unknown));
      expect(html).toContain("<input");
      expect(hrefs(html)).toEqual([]);
    }
    const q = question(a);
    expect(render({ ...q, page: q.page.replace(execution, "") })).toBe("");
    expect(render(statement(a, answer(), a))).toBe("");
    expect(render({ ...statement(a), evidence: undefined })).toBe("");
    a.evidence.data_source = "fixture:600519 · 2023 年年度报告";
    expect(render(question(a))).toBe("");
  });

  it("merges only pages supported by their own claim, separately per PDF", () => {
    const first = {
      ...answer("600519", 2023, moutai.toUpperCase()),
      provenance: { total: { page: 60 }, missing: { page: 59 } },
      flag_inputs: { flag: { missing: { page: 5 } } },
    };
    const second = {
      ...answer("600519", 2023, moutai),
      provenance: { total: { page: 60 }, current: { page: 63 } },
      flag_inputs: { flag: { current: { page: 7 } } },
    };
    const other = { ...answer("600309", 2019, wanhua), provenance: { total: { page: 213 } } };
    const result = statement(first, second, other);
    result.evidence = [
      page(first) + "\n        年报第 60 页",
      page(second) + "\n        年报第 60 页\n        年报第 59 页\n        年报第 5 页\n        年报第 63 页\n        年报第 7 页",
      page(other) + "\n        年报第 213 页",
    ];
    result.page = result.evidence.join("\n");
    expect(hrefs(render(result))).toEqual([
      moutaiUrl, moutaiUrl + "#page=7", moutaiUrl + "#page=60", moutaiUrl + "#page=63",
      wanhuaUrl, wanhuaUrl + "#page=213",
    ]);
  });

  it("does not use the echoed question as a source location", () => {
    const q = question({ ...answer("600309", 2019, wanhua), provenance: { assets: { page: 72 } } });
    q.page = "问的是什么\n    年报第 72 页的资产是多少？\n\n" + q.page +
      "\n        年报第 60 页「2019年12月31日」列";
    expect(hrefs(render(q))).toEqual([wanhuaUrl]);
  });

  it("checks page range, integer type and exact printed anchor without parsing the page", () => {
    const a = {
      ...answer("600519", 2023, moutai),
      provenance: {
        first: { page: 1 }, last: { page: 143 }, over: { page: 144 }, string: { page: "4" },
        zero: { page: 0 }, negative: { page: -2 }, fraction: { page: 2.5 }, partial: { page: 8 },
      },
      flag_inputs: { flag: { injected: { page: "1#other" }, over: { page: 145 } } },
    };
    const q = question(a);
    for (const n of [1, 143, 144, 145, 4, 0, -2, 2.5, 80, "1#other"]) q.page += `\n        年报第 ${n} 页`;
    expect(hrefs(render(q))).toEqual([moutaiUrl, moutaiUrl + "#page=1", moutaiUrl + "#page=143"]);
  });

  it("ignores malformed or absent optional structures without disabling the local check", () => {
    const a = answer("600309", 2019, wanhua);
    for (const bad of [null, 1, "x", [{ page: 6 }], { bad: null }, { bad: [{ page: 6 }] },
      { bad: { page: {} } }, { bad: { page: 214 } }]) {
      const q = question({ ...a, provenance: bad, flag_inputs: { malformed: bad } });
      q.page += "\n        年报第 6 页\n        年报第 214 页";
      const html = render(q);
      expect(html).toContain("<input");
      expect(hrefs(html)).toEqual([wanhuaUrl]);
    }
    const q = question({ ...a, provenance: { good: { page: 6 } }, flag_inputs: [{ field: { page: 9 } }] });
    q.page += "\n        年报第 6 页\n        年报第 9 页";
    expect(hrefs(render(q))).toEqual([wanhuaUrl, wanhuaUrl + "#page=6"]);
  });
});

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

describe("跨页附注的复核", () => {
  it.each([
    ["600519", 2023, moutai, moutaiUrl, 120, 121],
    ["600309", 2019, wanhua, wanhuaUrl, 169, 173],
  ] as const)("opens the relevant checkbox after the section start for %s", (code, year, hash, url, start, more) => {
    const a = answer(code, year, hash);
    a.flags = ["scope_change"];
    const entry = { page: start, value: "是", cell_state: "VALUE_PRESENT", column_header: null };
    a.flag_inputs = { scope_change: { "notes.consolidation_scope_change": entry } };
    const q = question(a);
    q.page += "\n        年报第 " + start + " 页起，见「合并范围的变更」";
    expect(hrefs(render(q))).toEqual([url, url + "#page=" + start, url + "#page=" + more]);
    expect(render(q)).toContain("其他原因的合并范围变动");
    expect(hrefs(render(question(a)))).toEqual([url]);
    a.flags = [];
    expect(hrefs(render(q))).not.toContain(url + "#page=" + more);
    a.flags = ["scope_change"];
    entry.value = "否";
    expect(hrefs(render(q))).not.toContain(url + "#page=" + more);
    entry.value = "是";
    a.flag_inputs = { scope_change: { "notes.business_combination_type": entry } };
    expect(hrefs(render(q))).not.toContain(url + "#page=" + more);
  });
});
