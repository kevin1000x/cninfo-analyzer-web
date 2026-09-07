import { useCallback, useEffect, useRef, useState } from "react";
import { AskForm } from "@/components/AskForm";
import { CoveragePanel } from "@/components/CoveragePanel";
import { EvidenceCard } from "@/components/EvidenceCard";
import { Chip } from "@/components/ui";
import {
  ask,
  getCoverage,
  type AnswerResponse,
  type Coverage,
} from "@/lib/auditApi";

/** Mirrors `service.api.MAX_QUESTION_BYTES`. */
const MAX_QUESTION_BYTES = 2000;

export function AuditView() {
  const [coverage, setCoverage] = useState<Coverage | null>(null);
  const [coverageError, setCoverageError] = useState<string | null>(null);
  const [question, setQuestion] = useState("");
  const [result, setResult] = useState<AnswerResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const inflight = useRef<AbortController | null>(null);

  useEffect(() => {
    const ctl = new AbortController();
    void (async () => {
      try {
        setCoverage(await getCoverage(ctl.signal));
      } catch (err) {
        if (ctl.signal.aborted) return;
        setCoverageError(err instanceof Error ? err.message : String(err));
      }
    })();
    return () => ctl.abort();
  }, []);

  useEffect(() => () => inflight.current?.abort(), []);

  const submit = useCallback(async (q: string) => {
    inflight.current?.abort();
    const ctl = new AbortController();
    inflight.current = ctl;
    setBusy(true);
    setError(null);
    try {
      const resp = await ask(q, ctl.signal);
      if (ctl.signal.aborted) return;
      setResult(resp);
    } catch (err) {
      if (ctl.signal.aborted) return;
      // A refusal arrives as 200 + a refusal body, so anything landing here is
      // transport, not the service declining to answer. Say which — conflating
      // them is exactly the confusion this product exists to prevent.
      setResult(null);
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (!ctl.signal.aborted) setBusy(false);
    }
  }, []);

  const pick = useCallback((code: string, year: number) => {
    setQuestion(`${code} ${year} 年的资产负债率是多少`);
  }, []);

  return (
    <div className="flex flex-col gap-6">
      <section>
        <h1 className="text-[28px] leading-tight font-semibold tracking-tight text-balance">
          可审计的财务分析
        </h1>
        <p className="mt-2 max-w-xl text-sm leading-relaxed text-fg-2 text-pretty">
          问一个问题，得到一个数，以及一条可独立复核的证据链：用了哪张表、哪个口径、
          依据哪条准则、读到的字段取值是多少、年报原文的 SHA-256 是什么。
          {/*
            What this page must never say: "经复核验证" or an agreement rate.
            The evidence-chain review (H2) has not passed — the gaps the reviewer
            named were fixed, but nobody has measured the post-fix numbers, and
            claiming a result we don't have would be the exact failure this
            product exists to prevent.
          */}
        </p>
        <div className="mt-4 flex flex-wrap gap-2">
          <Chip>数据源 · 巨潮年报原文</Chip>
          <Chip>逐字段人工核对</Chip>
          <Chip>拒答也给理由</Chip>
        </div>
      </section>

      {/* Scope before input. See the note in CoveragePanel. */}
      <CoveragePanel coverage={coverage} error={coverageError} onPick={pick} />

      <AskForm
        value={question}
        onChange={setQuestion}
        onSubmit={submit}
        busy={busy}
        maxBytes={MAX_QUESTION_BYTES}
      />

      <div aria-live="polite" aria-busy={busy}>
        {error ? (
          <div
            role="alert"
            className="rounded-[10px] border border-red-500/30 bg-surface p-4 shadow-[var(--shadow-panel)]"
          >
            <div className="text-sm font-medium text-red-600 dark:text-red-400">
              没能问到服务
            </div>
            <p className="mt-1.5 text-xs leading-relaxed text-fg-2">
              {error}
              <br />
              这是<span className="font-medium text-fg">连不上</span>
              ，不是「它拒绝回答」—— 拒答会带着理由正常返回。
              <br />
              本地开发时确认问答服务在跑：在 finaudit 仓库执行{" "}
              <code className="rounded bg-surface-2 px-1 font-mono">
                python -m service.api
              </code>
              ，然后重试。
            </p>
          </div>
        ) : null}
        {result && !error ? <EvidenceCard result={result} /> : null}
      </div>
    </div>
  );
}
