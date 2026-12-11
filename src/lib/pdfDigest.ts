import type { Answer, VerifyResponse } from "./auditApi";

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
  const files = new Map<string, string | null>();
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
    const previous = files.get(label);
    if (previous === undefined) files.set(label, pdf);
    else if (previous?.toLowerCase() !== digest) files.set(label, null);
  }
  if (report.read_as === "QUESTION") add(report.answer, page);
  else if (Array.isArray(evidence) && evidence.length === report.claims.length) {
    report.claims.forEach((claim, i) => add(claim.answer, evidence[i]));
  }
  return Array.from(files).flatMap(([label, digest]) => digest ? [{ label, digest }] : []);
}
