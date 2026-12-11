import { useRef, useState } from "react";
import { CopyTextButton } from "@/components/CopyTextButton";
import { Button, Chip } from "@/components/ui";
import type { Claim, Verdict, VerifyReport } from "@/lib/auditApi";

// Keep the server's claim text, reason, inherited context and evidence verbatim.
// Only INCONSISTENT uses red. Both uncheckable outcomes stay neutral.

type Tone = "neutral" | "success" | "warn" | "danger";

const TONE: Record<Verdict, { mark: string; chip: Tone }> = {
  CONSISTENT: { mark: "✅", chip: "success" },
  // danger, not warn: the paste asserts a number the annual report does not
  // support. That is the finding this page exists to surface.
  INCONSISTENT: { mark: "❌", chip: "danger" },
  AMBIGUOUS_BASIS: { mark: "⚠️", chip: "warn" },
  // Neutral, not warn: see the note above.
  NOT_COVERED: { mark: "—", chip: "neutral" },
  NOT_CHECKABLE: { mark: "·", chip: "neutral" },
};

const LABEL: Record<Verdict, string> = {
  CONSISTENT: "一致",
  INCONSISTENT: "不一致",
  AMBIGUOUS_BASIS: "口径未声明",
  NOT_COVERED: "核不了",
  NOT_CHECKABLE: "不是可核声明",
};

const ORDER: Verdict[] = [
  "CONSISTENT",
  "INCONSISTENT",
  "AMBIGUOUS_BASIS",
  "NOT_COVERED",
  "NOT_CHECKABLE",
];

interface VerdictListProps {
  report: VerifyReport;
  evidence?: (string | null)[];
}

export function VerdictList({ report, evidence }: VerdictListProps) {
  const [view, setView] = useState({
    report,
    revision: 0,
    filter: null as Verdict | null,
  });
  // Re-checking the same text still gives us a new report. Reset the filter
  // and re-key native disclosures together, before showing any of its rows.
  if (view.report !== report) {
    setView({ report, revision: view.revision + 1, filter: null });
  }

  // A missing slot could shift every subsequent page onto the wrong claim.
  const pages =
    Array.isArray(evidence) && evidence.length === report.claims.length
      ? evidence
      : undefined;

  return (
    <div className="flex min-w-0 flex-col gap-3">
      <div role="group" aria-label="按判定筛选" className="flex flex-wrap items-center gap-1.5">
        {[null, ...ORDER].map((v) => {
          const total = v ? report.counts[v] ?? 0 : report.claims.length;
          const selected = view.filter === v;
          return (
            <Button
              key={v ?? "all"}
              type="button"
              size="sm"
              aria-pressed={selected}
              disabled={!!v && !total}
              onClick={() => setView({ ...view, filter: v })}
              className={
                selected
                  ? "border-accent bg-accent-soft text-accent underline decoration-2 underline-offset-4"
                  : "border-border text-fg-2"
              }
            >
              {v ? LABEL[v] : "全部"}
              <span className="font-mono tabular-nums">{total}</span>
            </Button>
          );
        })}
      </div>

      <ol className="flex min-w-0 flex-col gap-2.5">
        {/* Both the ordinal and the evidence use the pre-filter index. */}
        {report.claims.map((claim, i) =>
          !view.filter || claim.verdict === view.filter ? (
            <ClaimRow
              key={`${view.revision}-${i}`}
              index={i + 1}
              claim={claim}
              evidence={pages?.[i]}
            />
          ) : null,
        )}
      </ol>
    </div>
  );
}

function ClaimRow({
  index,
  claim,
  evidence,
}: {
  index: number;
  claim: Claim;
  evidence?: string | null;
}) {
  const original = useRef<HTMLPreElement>(null);
  const tone = TONE[claim.verdict];
  const synthetic = claim.answer?.evidence?.data_source?.startsWith("fixture:");
  return (
    <li
      value={index}
      className="min-w-0 rounded-md border border-border bg-surface-2 px-3 py-2.5 wrap-anywhere"
    >
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
        <span aria-hidden className="text-sm">
          {tone.mark}
        </span>
        <span className="font-mono text-xs text-fg-2 tabular-nums">
          {index}.
        </span>
        <span className="min-w-0 flex-1 basis-28 text-[13px] leading-relaxed font-medium text-fg text-pretty">
          {claim.text}
        </span>
        <div className="ml-auto flex flex-wrap items-baseline justify-end gap-1.5">
          {synthetic ? (
            <Chip tone="warn" className="border-dashed">合成样例 · 不是真实公司</Chip>
          ) : null}
          <Chip tone={tone.chip}>{LABEL[claim.verdict]}</Chip>
        </div>
      </div>

      {claim.inherited ? (
        <p className="mt-1.5 font-mono text-xs text-fg-2">（{claim.inherited}）</p>
      ) : null}

      {claim.reason ? (
        <p className="mt-1.5 text-xs leading-relaxed text-fg-2 text-pretty">
          {claim.reason}
        </p>
      ) : null}

      {typeof evidence === "string" && evidence.trim() ? (
        <details className="group mt-1.5">
          <summary className="w-fit cursor-pointer rounded-md py-1.5 text-xs font-medium text-accent hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent">
            <span className="group-open:hidden">查看证据</span>
            <span className="hidden group-open:inline">收起证据</span>
            <span className="sr-only"> · 第 {index} 条</span>
          </summary>
          <CopyTextButton label={`复制第 ${index} 条证据`} text={evidence} original={original} />
          <pre
            ref={original}
            tabIndex={0}
            role="region"
            aria-label={`第 ${index} 条证据原文`}
            className="log-scroll mt-1 max-h-96 overflow-auto rounded-md border border-border bg-surface p-3 font-mono text-xs leading-[1.75] whitespace-pre-wrap wrap-anywhere text-fg-2 focus-visible:outline-2 focus-visible:outline-accent"
          >
            {evidence}
          </pre>
        </details>
      ) : claim.answer != null ? (
        <p className="mt-1.5 text-xs text-fg-2">逐条证据未返回，请查看下方完整报告。</p>
      ) : null}
    </li>
  );
}
