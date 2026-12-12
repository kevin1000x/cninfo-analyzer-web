import { useEffect, useRef, useState } from "react";
import { AskForm } from "@/components/AskForm";
import { CopyTextButton } from "@/components/CopyTextButton";
import { CoveragePanel } from "@/components/CoveragePanel";
import { DownloadReportButton } from "@/components/DownloadReportButton";
import { PdfDigestCheck } from "@/components/PdfDigestCheck";
import { ReplayLink } from "@/components/ReplayLink";
import { MAX_VERIFY_BYTES, type AuditDraft } from "@/lib/auditLink";
import { VerdictList } from "@/components/VerdictList";
import { Button, Chip } from "@/components/ui";
import {
  getCoverage,
  verify,
  type Coverage,
  type VerifyResponse,
} from "@/lib/auditApi";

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
export function CheckView({ draft }: { draft?: AuditDraft }) {
  const [coverage, setCoverage] = useState<Coverage | null>(null);
  const [coverageError, setCoverageError] = useState<string | null>(null);
  const [retry, setRetry] = useState(0);
  const [text, setText] = useState(draft?.text ?? "");
  const [prefill, setPrefill] = useState(draft);
  const [result, setResult] = useState<VerifyResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState("");
  const input = useRef<HTMLTextAreaElement>(null);
  const statusLine = useRef<HTMLSpanElement>(null);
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
  useEffect(() => {
    // The button can sit right at the bottom of a phone screen. Reveal the
    // initial status once, without following later progress or moving focus.
    if (busy) statusLine.current?.scrollIntoView({ block: "nearest" });
  }, [busy]);

  // A report belongs to one submission, even when two drafts happen to match.
  // An edit, example, coverage click or retry must retire it immediately.
  function reset() {
    setPrefill(undefined);
    inflight.current?.abort();
    inflight.current = null;
    setBusy(false);
    setProgress("");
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
      const response = await verify(draft, ctl.signal, (message) => {
        if (!ctl.signal.aborted) setProgress(message);
      });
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

      {prefill?.invalid ? (
        <p role="alert" className="text-sm text-fg-2">
          复算链接不完整或内容无效，未填入原文。请检查链接或手动粘贴。
        </p>
      ) : prefill?.text && (
        <p role="status" className="text-sm leading-relaxed text-fg-2">
          已从链接填入原文，尚未提交。请确认内容和来源，再点击「核一遍」。刷新页面会清空草稿。
        </p>
      )}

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

      <span ref={statusLine} role="status" aria-atomic="true"
        className={busy ? "scroll-mb-5 text-sm leading-relaxed text-fg-2 wrap-anywhere" : "sr-only"}>
        {busy ? progress || "已提交，等待核查服务响应…" : result ? "已生成核查报告" : ""}
      </span>
      {result && <Report result={result} text={text} />}
    </div>
  );
}

function Report({ result, text }: { result: VerifyResponse; text: string }) {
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
          <CopyTextButton label="复制完整报告" text={result.page} original={page} />
          <DownloadReportButton page={result.page} />
        </div>
      </header>

      <ReplayLink text={text} />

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
          style={result.page.length > 50_000
            ? { contentVisibility: "auto", containIntrinsicSize: "auto 32rem" }
            : undefined}
          className="log-scroll mt-2.5 max-h-[32rem] overflow-auto rounded-md border border-border bg-surface-2 p-3 font-mono text-xs leading-[1.75] whitespace-pre-wrap text-fg-2 wrap-anywhere focus-visible:ring-2 focus-visible:ring-accent/50 focus-visible:outline-none"
        >
          {result.page}
        </pre>
      </div>
    </article>
  );
}
