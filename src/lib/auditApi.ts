// Client for the finaudit answering service, always hitting `/api/audit/...`.
//
// This is a SECOND backend, separate from the cninfo pipeline behind
// `/api/proxy/...`. They are not interchangeable:
//
//   /api/proxy/*  → cninfo FastAPI. Stateful job runner, single job at a
//                   time, returns 429 on concurrency, streams SSE.
//   /api/audit/*  → finaudit. Stateless verification with optional NDJSON
//                   progress, no jobs or shared state between requests.
//
// Keeping them on separate routes (and separate Pages secrets) is deliberate:
// one is a long-running batch pipeline, the other must stay stateless — and
// merging them would quietly give the stateless one a job registry.

const BASE = "/api/audit";

/** One (company, year) we actually hold data for. */
export interface CoverageRow {
  /**
   * `"real"` — extracted from a CNINFO annual-report PDF, every field
   * hand-checked against the source.
   * `"synthetic"` — a fixture with made-up companies and made-up numbers.
   *
   * These must never be displayed as the same thing. Presenting synthetic
   * data as real is worse than the data itself being wrong.
   */
  nature: "real" | "synthetic";
  fixture_id: string;
  stock_code: string;
  fiscal_year: number;
  /** Only real rows carry one; fixtures' "company names" are invented. */
  short_name: string;
}

export interface MetricDefinition {
  id: string;
  name: string;
  version: number;
  aliases: string[];
}

export interface Coverage {
  /** Registered definitions only. No guarantee a report contains the inputs. */
  metrics?: MetricDefinition[];
  metric_details?: boolean;
  rows: CoverageRow[];
  counts: { real: number; synthetic: number; total: number };
  /** Server-authored. Render it verbatim — do not summarise or drop it. */
  notice: string;
}

export interface Refusal {
  refused: true;
  code: string;
  code_meaning: string;
  detail: string;
  metric_id: string | null;
  condition_index: number | null;
  source: string | null;
}

export interface Answer {
  question: string;
  question_sha256: string;
  metric_id: string | null;
  metric_version: number | null;
  entity: string | null;
  period: number | null;
  value: string | null;
  refused: boolean;
  refusal: Refusal | null;
  flags: string[];
  deferred_flags: string[];
  /** Optional field maps. Only the PDF shortcuts inspect their untrusted page numbers. */
  provenance?: unknown;
  flag_inputs?: unknown;
  evidence: {
    data_source?: string | null;
    source_pdf_sha256?: string | null;
    extraction_sha256?: string | null;
    metric_definition_version?: number | null;
    execution_hash?: string | null;
  };
  gate: string | null;
}

export interface AnswerResponse {
  answer: Answer;
  /**
   * The evidence page, already rendered by the server.
   *
   * 🔴 Render this VERBATIM. Do not reformat it, do not parse it into
   * components, do not "improve" it here. There is exactly one human-readable
   * contract for an answer and it lives server-side; a second rendering in the
   * browser would be a version nobody has ever reviewed.
   */
  page: string;
  /** Present when the refusal is "we don't have this company/year". */
  coverage_note?: string;
}

/**
 * One verdict on one claim. The set is CLOSED at five (`D-041` §3) — if a
 * sixth ever shows up here, the server changed a decision, not a detail.
 *
 * `NOT_COVERED` and `NOT_CHECKABLE` are SUCCESSFUL outcomes, not errors.
 * "We can't check this" is the honest answer when coverage is deliberately
 * narrow, and the UI must not style them as failures.
 */
export type Verdict =
  | "CONSISTENT"
  | "INCONSISTENT"
  | "AMBIGUOUS_BASIS"
  | "NOT_COVERED"
  | "NOT_CHECKABLE";

/** What the server decided the whole paste was. Shown first, never hidden. */
export type ReadAs = "QUESTION" | "STATEMENT";

export interface Claim {
  text: string;
  verdict: Verdict;
  verdict_meaning: string;
  /** What was actually sent downstream — differs from `text` when context was inherited. */
  asked: string | null;
  stated_value: string | null;
  stated_text: string | null;
  reason: string;
  /**
   * Non-null when subject/period were carried over from an earlier sentence.
   *
   * 🔴 Render it. If the system inherited the WRONG company or year, the
   * reader has to be able to see that at a glance — that is the whole point
   * of printing how the input was read.
   */
  inherited: string | null;
  answer: Answer | null;
}

export interface VerifyReport {
  text: string;
  read_as: ReadAs;
  claims: Claim[];
  /** All five keys always present — a missing key and a zero are not the same thing. */
  counts: Record<Verdict, number>;
  /** Only when `read_as === "QUESTION"`: the plain answering path, unchanged. */
  answer: Answer | null;
}

export interface VerifyResponse {
  report: VerifyReport;
  /** Same order as claims. A null slot means that claim has no evidence page. */
  evidence?: (string | null)[];
  /**
   * The report page, already rendered by the server.
   *
   * 🔴 Same rule as `AnswerResponse.page`: render VERBATIM. There is exactly
   * one human-readable contract and it lives server-side (`render_report`).
   */
  page: string;
  /** Present when a model was configured but unreachable this request. */
  model_note?: string;
}

export class AuditApiError extends Error {
  public readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

// Include the response body in the deadline. A cold service may need time to
// start, but a stalled response must leave the form available for a retry.
async function requestJson<T>(
  path: string,
  init: RequestInit,
  onProgress?: (message: string) => void,
  validate?: (data: T) => Promise<void>,
): Promise<T> {
  const { signal } = init;
  signal?.throwIfAborted();
  const controller = new AbortController();
  const cancel = () => controller.abort(signal?.reason);
  signal?.addEventListener("abort", cancel, { once: true });
  const timer = setTimeout(() => controller.abort(), 30_000);
  try {
    const resp = await fetch(BASE + path, { ...init, signal: controller.signal });
    const data = await readResponse<T>(resp, controller.signal, path === "/verify", onProgress);
    if (validate) {
      // Web Crypto cannot cancel a digest. Stop waiting for it on edit or
      // timeout and never publish the result of the abandoned request.
      controller.signal.throwIfAborted();
      const interrupted = new Promise<never>((_, reject) => {
        controller.signal.addEventListener("abort", () => reject(controller.signal.reason), { once: true });
      });
      await Promise.race([validate(data), interrupted]);
    }
    controller.signal.throwIfAborted();
    return data;
  } catch (error) {
    // Editing or leaving the view is a silent cancellation. A timeout keeps
    // the caller's signal live so its retry controls still render.
    signal?.throwIfAborted();
    if (controller.signal.aborted) {
      throw new AuditApiError(504, "核查服务响应超时，请重试。");
    }
    throw error;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", cancel);
  }
}

const NDJSON = "application/x-ndjson";
// An 8,000-byte paste can produce 4,000 verdicts (~3.54 MB) even with
// the server's 24-check limit. Count actual decompressed bytes from fetch.
const MAX_VERIFY_RESPONSE_BYTES = 16 * 1024 * 1024;
const MAX_SINGLE_RESPONSE_BYTES = 1024 * 1024;
// The service currently sends two short labels, each under 64 UTF-8 bytes.
const MAX_PROGRESS_MESSAGES = 32;
const MAX_PROGRESS_BYTES = 512;

// Only complete progress records are visible immediately. Hold the single
// result until EOF so a second result or a broken last frame cannot win.
async function readResponse<T>(
  response: Response,
  signal: AbortSignal,
  verifying: boolean,
  onProgress?: (message: string) => void,
): Promise<T> {
  const invalid = new AuditApiError(502, verifying ? "未收到完整的核查报告，请重试。" : "未收到完整响应，请重试。");
  const limit = verifying ? MAX_VERIFY_RESPONSE_BYTES : MAX_SINGLE_RESPONSE_BYTES;
  const type = response.headers.get("Content-Type")?.split(";", 1)[0].trim().toLowerCase();
  // Only 200 carries a complete report, even when a partial response ends
  // on a valid JSON or NDJSON record boundary.
  if (response.ok && (response.status !== 200 || (type === NDJSON && !onProgress))) {
    void response.body?.cancel().catch(() => {});
    throw invalid;
  }
  if (!response.body) throw response.ok ? invalid : httpError(response.status, "");
  // A legacy backend can answer the same POST once with plain JSON.
  const progress = response.ok && type === NDJSON ? onProgress : undefined;
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const encoder = new TextEncoder();
  const reader = response.body.getReader();
  const cancel = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener("abort", cancel, { once: true });
  let bytes = 0;
  let messages = 0;
  let tail = "";
  let result: T | undefined;
  try {
    signal.throwIfAborted();
    while (true) {
      const { done, value } = await reader.read();
      signal.throwIfAborted();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > limit) throw invalid;
      const chunk = decoder.decode(value, { stream: true });
      if (!progress) {
        tail += chunk;
        continue;
      }
      // Scan only new text. Splitting a malformed chunk on every LF can
      // create millions of entries before we get to the first bad line.
      let start = 0;
      for (let end = chunk.indexOf("\n"); end !== -1; end = chunk.indexOf("\n", start)) {
        signal.throwIfAborted();
        if (result !== undefined) throw invalid;
        const line = tail + chunk.slice(start, end);
        start = end + 1;
        tail = "";
        const record: unknown = JSON.parse(line);
        if (!record || typeof record !== "object" || Array.isArray(record)) throw invalid;
        if ("progress" in record) {
          const message = record.progress;
          if (messages >= MAX_PROGRESS_MESSAGES || Object.keys(record).length !== 1 ||
              typeof message !== "string" || message.length > MAX_PROGRESS_BYTES ||
              !message.trim() || encoder.encode(message).length > MAX_PROGRESS_BYTES) throw invalid;
          messages++;
          progress(message);
        } else {
          result = record as T;
        }
      }
      tail += chunk.slice(start);
    }
    tail += decoder.decode();
    if (!response.ok) throw httpError(response.status, tail);
    if (!progress) return JSON.parse(tail) as T;
    if (tail || result === undefined) throw invalid;
    return result;
  } catch (error) {
    // Avoid exposing raw data from the JSON parser or decoder in an error.
    cancel();
    signal.throwIfAborted();
    if (error instanceof AuditApiError) throw error;
    throw invalid;
  } finally {
    signal.removeEventListener("abort", cancel);
    reader.releaseLock();
  }
}

function httpError(status: number, text: string) {
  let detail = text;
  try {
    const parsed = JSON.parse(text) as { detail?: string };
    if (parsed && typeof parsed.detail === "string") detail = parsed.detail;
  } catch {
    // not JSON; keep the raw text
  }
  return new AuditApiError(status, detail || `HTTP ${status}`);
}

function validCatalog(metrics: MetricDefinition[]) {
  const present = (s: unknown) => typeof s === "string" && !!s.trim();
  return Array.isArray(metrics) && metrics.length > 0 &&
    metrics.every(m =>
      present(m?.id) && present(m.name) && Number.isSafeInteger(m.version) && m.version > 0 &&
      Array.isArray(m.aliases) && m.aliases.every(present)
    ) && new Set(metrics.map(m => m.id)).size === metrics.length;
}

export async function getCoverage(signal?: AbortSignal): Promise<Coverage> {
  const data = await requestJson<Coverage>("/coverage", { signal });
  if (
    typeof data?.notice !== "string" || !data.notice.trim() ||
    !Array.isArray(data.rows) ||
    !data.rows.every(r =>
      (r?.nature === "real" || r?.nature === "synthetic") &&
      typeof r.stock_code === "string" && typeof r.short_name === "string" &&
      Number.isInteger(r.fiscal_year)
    )
  ) {
    throw new AuditApiError(502, "覆盖清单不完整，请重新加载。");
  }
  // An optional picker must not make an older or partially upgraded service unusable.
  if (data.metrics !== undefined && !validCatalog(data.metrics)) delete data.metrics;
  return data;
}

async function sha256(bytes: Uint8Array<ArrayBuffer>) {
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, "0")).join("");
}

/** Read a registered definition. This request never includes a draft or company. */
export async function getMetricExplanation(metric: MetricDefinition, signal?: AbortSignal): Promise<string> {
  const invalid = new AuditApiError(502, "指标口径不完整或版本已更改，请刷新覆盖清单。");
  if (!validCatalog([metric]) || !/^[a-z][a-z0-9_]{0,127}$/.test(metric.id)) throw invalid;
  const data = await requestJson<MetricDefinition & { page: string; page_sha256: string }>(
    "/coverage?metric=" + metric.id, { signal },
  );
  const title = `${metric.name}    ${metric.id}    版本 ${metric.version}\n`;
  if (!validCatalog([data]) || data.id !== metric.id || data.name !== metric.name ||
      data.version !== metric.version || data.aliases.length !== metric.aliases.length ||
      data.aliases.some((alias, i) => alias !== metric.aliases[i]) ||
      typeof data.page !== "string" || !data.page.startsWith(title) ||
      (metric.aliases.length && !data.page.startsWith(title + "也叫：" + metric.aliases.join("、") + "\n")) ||
      !data.page.split("\n系统实际执行的表达式\n")[1]?.trim() || !globalThis.crypto?.subtle) throw invalid;
  // Compare the received UTF-8 text with the server-rendered page digest.
  // This detects corruption, but cannot authenticate the service itself.
  const hex = await sha256(new TextEncoder().encode(data.page));
  signal?.throwIfAborted();
  if (hex !== data.page_sha256) throw invalid;
  return data.page;
}

export async function ask(
  question: string,
  signal?: AbortSignal,
): Promise<AnswerResponse> {
  return requestJson<AnswerResponse>("/answer", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    // Only a question string goes over this wire. There is deliberately no
    // file upload, no CSV, no pasted table: the service answers from public
    // annual reports only, and accepting a user's own financial data would
    // remove the compliance premise the whole project rests on.
    body: JSON.stringify({ question }),
    signal,
  });
}

const verdicts: Record<Verdict, number> = {
  CONSISTENT: 0,
  INCONSISTENT: 0,
  AMBIGUOUS_BASIS: 0,
  NOT_COVERED: 0,
  NOT_CHECKABLE: 0,
};

function validAnswer(answer: Answer) {
  const evidence = answer?.evidence;
  if (!evidence || typeof evidence !== "object" || Array.isArray(evidence)) return false;
  const { data_source: source, execution_hash: hash } = evidence;
  if (source != null && typeof source !== "string") return false;
  if (answer.refused === true) return answer.value === null && answer.refusal?.refused === true;
  // Values are serialised Python Decimals. Converting through Number here
  // would lose precision and accept non-decimal formats.
  return answer.refused === false && answer.refusal === null &&
    typeof answer.value === "string" && /^-?\d+(?:\.\d+)?(?:E[+-]?\d+)?$/.test(answer.value) &&
    typeof source === "string" && source.trim().length > 0 &&
    typeof hash === "string" && /^[0-9a-f]{64}$/.test(hash);
}

// A malformed successful HTTP response should not turn into a blank report,
// a missing verdict, or an uncaught exception while rendering the results.
function validReport(data: VerifyResponse) {
  if (typeof data?.page !== "string" || !data.page.trim() ||
      (data.model_note != null && typeof data.model_note !== "string")) return false;
  const report = data.report;
  if (typeof report?.text !== "string" || !report.text.trim() ||
      !Array.isArray(report.claims) || !report.counts) return false;
  if (report.read_as === "QUESTION") {
    if (report.claims.length || !report.answer || !validAnswer(report.answer) ||
        !matchesAnswer(report.text, report.answer, data.page)) return false;
  } else if (report.read_as !== "STATEMENT" || !report.claims.length || report.answer !== null) {
    return false;
  }
  const counts = { ...verdicts };
  for (const c of report.claims) {
    if (typeof c?.text !== "string" || !c.text.trim() ||
        typeof c.reason !== "string" || !c.reason.trim() ||
        (c.inherited !== null && typeof c.inherited !== "string") ||
        typeof c.verdict !== "string" || !Object.hasOwn(counts, c.verdict)) return false;
    if (c.answer === null) {
      if (c.verdict !== "NOT_CHECKABLE" && c.verdict !== "NOT_COVERED") return false;
    } else {
      if (c.verdict === "NOT_CHECKABLE" || !validAnswer(c.answer)) return false;
      // A refusal can explain an uncovered claim, never a numerical verdict.
      if (c.verdict !== "NOT_COVERED" && c.answer.refused) return false;
    }
    counts[c.verdict]++;
  }
  return (Object.keys(counts) as Verdict[]).every(v => report.counts[v] === counts[v]);
}

// Match Python splitlines() and str.split() in agent.verify._normalize_lines.
// Line breaks affect the interpretation of claims. JS trim() treats BOM as
// whitespace and omits some Python separators, so use the wire rules here.
function normalizedPaste(text: string) {
  // eslint-disable-next-line no-control-regex
  const breaks = /[\n\r\f\v\u001c-\u001e\u0085\u2028\u2029]/u;
  // eslint-disable-next-line no-control-regex
  const spaces = /[\p{White_Space}\u001f]+/u;
  return text.split(breaks)
    .map(line => line.split(spaces).filter(Boolean).join(" "))
    .filter(Boolean).join("\n");
}

function matchesPaste(text: string, { report, evidence }: VerifyResponse) {
  const echo = report.text;
  const original = normalizedPaste(text);
  return original === echo ||
    // The original service, predating indexed evidence, flattened all lines.
    (evidence === undefined && original.replaceAll("\n", " ") === echo);
}

// The calculation hash is shared by claims about the same metric, company
// and year. Match each digest only on its own appendix line, never on text
// echoed from the submitted question.
function hasFingerprint(snippet: string, label: string, digest: unknown) {
  if (typeof digest !== "string" || !/^[0-9a-f]{64}$/.test(digest)) return false;
  const heading = "\n      " + label + "\n      ↳ ";
  const at = snippet.indexOf(heading);
  return at >= 0 && at === snippet.lastIndexOf(heading) &&
    snippet.startsWith(digest + "\n", at + heading.length);
}

// A claim may include a prefix inherited from a previous line, so it can
// exceed the 8,000-byte input limit. Bound both allocation and crypto work.
const MAX_QUESTION_BYTES = 32 * 1024;
const MAX_CHECKED_CLAIMS = 24;

// The server hashes " ".join(question.split()) even for refusals that
// retain the original line breaks. Match str.split(), not JS trim().
function normalizedQuestion(text: string) {
  // eslint-disable-next-line no-control-regex
  return text.split(/[\p{White_Space}\u001c-\u001f]+/u).filter(Boolean).join(" ");
}

function matchesAnswer(asked: string, answer: Answer, page: string) {
  if (asked.length > MAX_QUESTION_BYTES) return false;
  // Parenthetical wraps may survive in the input, while the question
  // normalized by the backend uses one space.
  return (answer.question === asked || answer.question === normalizedQuestion(asked)) &&
    hasFingerprint(page, "这次提问的指纹", answer.question_sha256) &&
    hasFingerprint(page, "这次执行的指纹", answer.evidence.execution_hash);
}

// Null means this browser could not compute the digest at all.
async function questionMatchesDigest(answer: Answer): Promise<boolean | null> {
  const text = answer.question;
  // TextEncoder would silently replace lone surrogates with U+FFFD.
  if (text.length > MAX_QUESTION_BYTES || /[\ud800-\udfff]/u.test(text)) return false;
  const bytes = new TextEncoder().encode(normalizedQuestion(text));
  if (!bytes.length || bytes.length > MAX_QUESTION_BYTES) return false;
  try {
    if (!globalThis.crypto?.subtle) return null;
    return await sha256(bytes) === answer.question_sha256;
  } catch {
    return null;
  }
}

async function aligned(data: VerifyResponse) {
  const { evidence, page, report } = data;
  if (!Array.isArray(evidence) || evidence.length !== report.claims.length) return false;
  // Verify the exact numbered suffix emitted by render_report. A substring
  // alone could end after the hashes and omit the final result or PDF digest.
  const rule = "=".repeat(68);
  let end = page.length;
  const answers: Answer[] = [];
  for (let i = evidence.length - 1; i >= 0; --i) {
    const snippet = evidence[i];
    const { answer, asked, inherited, text } = report.claims[i];
    if (answer === null) {
      if (snippet !== null) return false;
      continue;
    }
    if (typeof snippet !== "string" || !snippet.startsWith("问的是什么\n")) return false;
    if (typeof asked !== "string" || !(inherited ? asked.endsWith(text) : asked === text) ||
        !matchesAnswer(asked, answer, snippet)) return false;
    const section = `\n${rule}\n第 ${i + 1} 条的证据链\n${rule}\n${snippet}\n`;
    if (!page.endsWith(section, end)) return false;
    end -= section.length;
    if (answers.length >= MAX_CHECKED_CLAIMS) return false;
    answers.push(answer);
  }
  return (await Promise.all(answers.map(questionMatchesDigest))).every(Boolean);
}

/**
 * The one input box (`D-041` §1).
 *
 * Send a paragraph; the server decides whether it is a question or a set of
 * claims to check. There is deliberately no mode flag on this call: checking
 * is a SUPERSET of asking (to check "净利率 50.6%" the system must compute
 * 净利率 first), so a client-side toggle would be a second, competing answer
 * to a question the server already answers — and the server's answer is the
 * one printed on the report.
 */
export async function verify(
  text: string,
  signal?: AbortSignal,
  onProgress?: (message: string) => void,
): Promise<VerifyResponse> {
  // Python and JS disagree about whether a pasted BOM is whitespace.
  // Use a three-byte space on the wire so old services never create a BOM-only
  // claim. This preserves number boundaries, the byte limit, and the local draft.
  const wireText = text.replaceAll("\uFEFF", "\u3000");
  return requestJson<VerifyResponse>("/verify", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(onProgress && { Accept: NDJSON }),
    },
    // One string. No file upload, no CSV, no pasted spreadsheet.
    // A pasted CONCLUSION is a claim to be judged; a pasted STATEMENT OF
    // ACCOUNTS would be the user's own financial data, and accepting it would
    // remove the compliance premise the whole project rests on (`D-010`).
    body: JSON.stringify({ text: wireText }),
    signal,
  }, onProgress, async data => {
    if (!validReport(data) || !matchesPaste(wireText, data)) {
      throw new AuditApiError(502, "核查报告不完整，请重试。");
    }
    if (data.report.answer) {
      const verified = await questionMatchesDigest(data.report.answer);
      if (verified === null) {
        throw new AuditApiError(502, "无法核对提问指纹，请在支持 Web Crypto 的 HTTPS 或本机页面重试。");
      }
      if (!verified) throw new AuditApiError(502, "收到的提问指纹与题面不符，请重新核查。");
    }
    if (data.evidence !== undefined && !await aligned(data)) delete data.evidence;
  });
}

/** Group coverage rows by company so the panel lists companies, not rows. */
export function byCompany(rows: CoverageRow[]): Array<{
  nature: CoverageRow["nature"];
  stock_code: string;
  short_name: string;
  years: number[];
}> {
  const map = new Map<
    string,
    {
      nature: CoverageRow["nature"];
      stock_code: string;
      short_name: string;
      years: number[];
    }
  >();
  for (const r of rows) {
    // Key on nature too: a synthetic 900001 and a real 900001 would be
    // different things, and merging them would erase exactly the distinction
    // this panel exists to show.
    const key = `${r.nature}:${r.stock_code}`;
    const found = map.get(key);
    if (found) {
      if (!found.years.includes(r.fiscal_year)) found.years.push(r.fiscal_year);
      if (!found.short_name && r.short_name) found.short_name = r.short_name;
    } else {
      map.set(key, {
        nature: r.nature,
        stock_code: r.stock_code,
        short_name: r.short_name,
        years: [r.fiscal_year],
      });
    }
  }
  const out = [...map.values()];
  for (const c of out) c.years.sort((a, b) => a - b);
  // Real first — it is what the product is actually for; fixtures are a
  // demonstration of behaviour, not a claim of coverage.
  out.sort((a, b) =>
    a.nature === b.nature
      ? a.stock_code.localeCompare(b.stock_code)
      : a.nature === "real"
        ? -1
        : 1,
  );
  return out;
}
