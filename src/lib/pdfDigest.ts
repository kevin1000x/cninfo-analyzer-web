import type { Answer, VerifyResponse } from "./auditApi";

// Only these exact public files have known URLs and page bounds. Never derive a
// destination from response text, source metadata or user input.
const PUBLIC_PDFS = [
  {
    entity: "600519", period: 2023, pageCount: 143,
    scopeStart: 120, scopeOther: 121,
    digest: "2125ff97a452ea79b0d784e2432f7d224b6aecc330b644b593477d69e22f4ed1",
    url: "https://static.cninfo.com.cn/finalpage/2024-04-03/1219506510.PDF",
  },
  {
    entity: "600309", period: 2019, pageCount: 213,
    scopeStart: 169, scopeOther: 173,
    digest: "87411c60fd8471d7b9cdfe4a0f127c660622634e34905d21ad5e1c539a682d12",
    url: "https://static.cninfo.com.cn/finalpage/2020-03-31/1207432775.PDF",
  },
];

type Original = {
  url: string;
  pageCount: number;
  pages: Set<number>;
  scopeOther?: number;
};
export type ReportPdf = { label: string; digest: string; original?: Original };

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function addPages(answer: Answer, snippet: string, { pages, pageCount }: Original) {
  function addFields(fields: unknown) {
    if (!isRecord(fields)) return;
    for (const field of Object.values(fields)) {
      if (!isRecord(field)) continue;
      const n = field.page;
      if (typeof n === "number" && Number.isInteger(n) && n >= 1 && n <= pageCount &&
          // Only the dedicated source lines have this indentation. An echoed
          // question may mention a page number without providing evidence.
          snippet.includes(`\n        年报第 ${n} 页`)) pages.add(n);
    }
  }
  addFields(answer.provenance);
  if (isRecord(answer.flag_inputs)) Object.values(answer.flag_inputs).forEach(addFields);
}

function isDigest(value: unknown): value is string {
  return typeof value === "string" && /^[a-f0-9]{64}$/i.test(value);
}

function hasDigest(snippet: string, value: unknown): value is string {
  return isDigest(value) &&
    new RegExp(`(?:^|[^0-9a-fA-F])${value}(?![0-9a-fA-F])`).test(snippet);
}

export function compareDigest(input: string, expected: string) {
  const value = input.trim();
  if (!value) return "idle";
  if (!isDigest(value)) return "invalid";
  return value.toLowerCase() === expected.toLowerCase() ? "match" : "different";
}

// Use structured evidence only. Check the anchors against the original page
// without splitting it or recovering missing fields from the rendered text.
export function reportPdfs({ report, page, evidence }: VerifyResponse) {
  const files = new Map<string, ReportPdf | null>();
  function add(answer: Answer | null, snippet?: string | null) {
    if (!answer || typeof snippet !== "string" || !page.includes(snippet)) return;
    const { entity, period, evidence: ev } = answer;
    const { data_source: source, execution_hash: hash, source_pdf_sha256: pdf } = ev;
    if (typeof entity !== "string" || !/^\d{6}$/.test(entity) ||
        typeof period !== "number" || !/^\d{4}$/.test(String(period)) ||
        typeof source !== "string" || !source.startsWith("annual-report:") ||
        !snippet.includes(source) || !hasDigest(snippet, pdf) || !hasDigest(snippet, hash)) return;

    const label = `${entity} · ${period}`;
    const digest = pdf.toLowerCase();
    if (!new RegExp(`[^0-9]${label} 年年度报告`).test(source) || digest === hash.toLowerCase()) return;
    if (source.includes("SHA-256") &&
        !source.includes(`年报 PDF SHA-256 ${pdf.slice(0, 16)}…`)) return;
    const extraction = ev.extraction_sha256;
    if (extraction != null && (!hasDigest(snippet, extraction) ||
        digest === extraction.toLowerCase())) return;

    // Conflicting PDFs for the same company and year make that target ambiguous.
    let file = files.get(label);
    if (file === null) return;
    if (file && file.digest.toLowerCase() !== digest) {
      files.set(label, null);
      return;
    }
    const match = PUBLIC_PDFS.find(entry =>
      entry.entity === entity && entry.period === period && entry.digest === digest);
    if (!file) {
      file = { label, digest: pdf };
      if (match) file.original = { url: match.url, pageCount: match.pageCount, pages: new Set() };
      files.set(label, file);
    }
    if (!file.original || !match) return;
    addPages(answer, snippet, file.original);
    // The cited page is the start of a section. This separate reading aid points
    // to its "其他原因" checkbox in these two PDFs only. It never adds a citation.
    const { flag_inputs: inputs, flags } = answer;
    if (!Array.isArray(flags) || !flags.includes("scope_change") ||
        !isRecord(inputs) || !isRecord(inputs.scope_change)) return;
    const field = inputs.scope_change["notes.consolidation_scope_change"];
    if (isRecord(field) && field.value === "是" && field.cell_state === "VALUE_PRESENT" &&
        field.page === match.scopeStart && field.column_header === null &&
        snippet.includes(`\n        年报第 ${match.scopeStart} 页起，见「合并范围的变更」`)) {
      file.original.scopeOther = match.scopeOther;
    }
  }
  if (report.read_as === "QUESTION") add(report.answer, page);
  else if (Array.isArray(evidence) && evidence.length === report.claims.length) {
    report.claims.forEach((claim, i) => add(claim.answer, evidence[i]));
  }
  return Array.from(files.values()).filter(file => file !== null);
}
