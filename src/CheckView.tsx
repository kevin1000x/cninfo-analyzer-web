import { useEffect, useRef, useState } from "react";
import { AskForm } from "@/components/AskForm";
import { CoveragePanel } from "@/components/CoveragePanel";
import { PdfDigestCheck } from "@/components/PdfDigestCheck";
import { VerdictList } from "@/components/VerdictList";
import { Button, Chip } from "@/components/ui";
import {
  getCoverage,
  verify,
  type Coverage,
  type VerifyResponse,
} from "@/lib/auditApi";

/** Mirrors service.api.MAX_VERIFY_BYTES. */
const MAX_VERIFY_BYTES = 8000;

const EXAMPLES = [
  {
    label: "口径对照",
    text: "贵州茅台 2023 年净利率 50.6%，贵州茅台 2023 年归母净利率 50.6%。",
  },
  {
    label: "五态示例",
    text: "贵州茅台 2023 年毛利率 91.96%，净利率 50.6%，流动比率 4.0，宁德时代 2023 年毛利率 22.9%，盈利能力持续增强。",
  },
];

function message(err: unknown) {
  return err instanceof Error && err.message ? err.message : "服务暂时不可用，请稍后重试。";
}

/** One input for questions and claims. Only the server decides which (D-041). */
export function CheckView() {
  const [coverage, setCoverage] = useState<Coverage | null>(null);
  const [coverageError, setCoverageError] = useState<string | null>(null);
  const [retry, setRetry] = useState(0);
  const [text, setText] = useState("");
  const [result, setResult] = useState<VerifyResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLTextAreaElement>(null);
  const inflight = useRef<AbortController | null>(null);

  useEffect(() => {
    const ctl = new AbortController();
    getCoverage(ctl.signal).then(
      (data) => {
        if (!ctl.signal.aborted) setCoverage(data);
      },
      (err) => {
        if (!ctl.signal.aborted) setCoverageError(message(err));
      },
    );
    return () => ctl.abort();
  }, [retry]);

  useEffect(() => () => inflight.current?.abort(), []);

  // A report belongs to one submission, even when two drafts happen to match.
  // An edit, example, coverage click or retry must retire it immediately.
  function reset() {
    inflight.current?.abort();
    inflight.current = null;
    setBusy(false);
    setResult(null);
    setError(null);
  }

  function edit(draft: string) {
    reset();
    setText(draft);
  }

  function pick(code: string, year: number, metric = "资产负债率") {
    edit(`${code} ${year} 年的${metric}是多少？`);
    input.current?.focus();
  }

  async function submit(draft: string) {
    reset();
    const ctl = new AbortController();
    inflight.current = ctl;
    setBusy(true);
    try {
      const response = await verify(draft, ctl.signal);
      if (!ctl.signal.aborted) setResult(response);
    } catch (err) {
      if (!ctl.signal.aborted) setError(message(err));
    } finally {
      if (!ctl.signal.aborted) {
        inflight.current = null;
        setBusy(false);
      }
    }
  }

  return (
    <div className="flex flex-col gap-6">
      <section>
        <h1 className="text-[28px] leading-tight font-semibold tracking-tight text-balance">
          结论核查
        </h1>
        <p className="mt-2 text-sm leading-relaxed text-fg-2 text-pretty">
          粘贴财报分析结论，逐条核对口径与数值。每条可核声明都能查到计算依据和取数出处。
        </p>
      </section>

      <CoveragePanel
        coverage={coverage}
        error={coverageError}
        onPick={pick}
        onRetry={() => {
          setCoverageError(null);
          setRetry((n) => n + 1);
        }}
      />

      {coverage && (
        <AskForm
          inputRef={input}
          value={text}
          onChange={edit}
          onSubmit={submit}
          busy={busy}
          maxBytes={MAX_VERIFY_BYTES}
          label="财务结论或问题"
          placeholder="例如，贵州茅台 2023 年毛利率是多少？"
          submitLabel="核一遍"
          busyLabel="正在核查…"
          emptyHint="请先粘贴一段结论，或写一个问题。"
          hint="仅输入公开信息。若服务配置了模型，可能会向模型发送问题。"
          rows={4}
          examples={EXAMPLES}
        />
      )}

      {error && (
        <div
          role="alert"
          className="rounded-[10px] border border-red-500/30 bg-surface p-4 shadow-[var(--shadow-panel)]"
        >
          <div className="text-sm font-medium text-red-600 dark:text-red-400">
            未取得核查结果
          </div>
          <p className="mt-1.5 text-xs leading-relaxed text-fg-2 wrap-anywhere">{error}</p>
          <Button type="button" className="mt-3" onClick={() => submit(text)}>
            重新核查
          </Button>
        </div>
      )}

      <span role="status" className="sr-only">
        {busy ? "正在核查" : result ? "已生成核查报告" : ""}
      </span>
      {result && <Report result={result} />}
    </div>
  );
}

// Keep clipboard feedback scoped to this report. If the user has already
// edited the input, a delayed clipboard rejection must not select a new report.
function Report({ result }: { result: VerifyResponse }) {
  const { report } = result;
  const page = useRef<HTMLPreElement>(null);
  const article = useRef<HTMLElement>(null);
  useEffect(() => {
    // A keyboard submission leaves focus in the form, potentially a screen
    // above the new report on phones. Do not pull focus back from navigation.
    const active = document.activeElement;
    if (active === document.body || active?.closest("form")) {
      article.current?.focus({ preventScroll: true });
      article.current?.scrollIntoView({ block: "start" });
    }
  }, []);
  const [copyState, setCopyState] = useState<"idle" | "copying" | "done" | "manual">("idle");

  async function copy() {
    setCopyState("copying");
    try {
      await navigator.clipboard.writeText(result.page);
      if (page.current) setCopyState("done");
    } catch {
      if (!page.current) return;
      page.current.focus();
      window.getSelection()?.selectAllChildren(page.current);
      setCopyState("manual");
    }
  }

  return (
    <article
      ref={article}
      aria-label="核查报告"
      tabIndex={-1}
      className="min-w-0 scroll-mt-16 overflow-hidden focus-visible:outline-2 focus-visible:outline-accent rounded-[10px] border border-border bg-surface shadow-[var(--shadow-panel)]"
    >
      {/* Always surface the server's interpretation before any verdicts. */}
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-4 py-3">
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1.5">
          <span className="text-xs font-medium text-fg-2">我把这段话读成</span>
          <span className="text-base font-semibold text-fg">
            {report.read_as === "QUESTION" ? "一个提问" : "待核声明"}
          </span>
          {report.answer?.evidence.data_source?.startsWith("fixture:") && (
            <Chip tone="warn" className="border-dashed">合成样例 · 不是真实公司</Chip>
          )}
          {report.read_as === "STATEMENT" && (
            <span className="font-mono text-xs text-fg-2 tabular-nums">
              拆出 {report.claims.length} 条
            </span>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span role="status" className="text-xs text-fg-2">
            {copyState === "manual" && "无法自动复制，请手动复制选中的报告。"}
            {copyState === "done" && "已复制"}
          </span>
          <Button type="button" size="sm" className="h-9" onClick={copy} disabled={copyState === "copying"}>
            复制完整报告
          </Button>
        </div>
      </header>

      {result.model_note && (
        <p className="border-b border-border px-4 py-3 text-[13px] leading-relaxed text-fg-2 wrap-anywhere">
          {result.model_note}
        </p>
      )}

      {report.read_as === "STATEMENT" && (
        <div className="border-b border-border px-4 py-3.5">
          <VerdictList report={report} evidence={result.evidence} />
        </div>
      )}

      <div className="px-4 py-3.5">
        <h3 className="text-sm font-medium text-fg">核查报告与证据链</h3>
        <PdfDigestCheck result={result} />
        {/* Service-authored text. Preserve the original indentation and every digit. */}
        <pre
          ref={page}
          tabIndex={0}
          aria-label="完整核查报告原文"
          className="log-scroll mt-2.5 max-h-[32rem] overflow-auto rounded-md border border-border bg-surface-2 p-3 font-mono text-xs leading-[1.75] whitespace-pre-wrap text-fg-2 wrap-anywhere focus-visible:ring-2 focus-visible:ring-accent/50 focus-visible:outline-none"
        >
          {result.page}
        </pre>
      </div>
    </article>
  );
}
