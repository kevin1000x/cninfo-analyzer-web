import { useRef, useState } from "react";
import { CopyTextButton } from "@/components/CopyTextButton";
import { Button, Chip } from "@/components/ui";
import { filterClaims } from "@/lib/claimFilter";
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

const PAGE_SIZE = 24;

export function VerdictList({ report, evidence }: VerdictListProps) {
  const find = useRef<HTMLInputElement>(null);
  const pager = useRef<HTMLElement>(null);
  const pageSelect = useRef<HTMLSelectElement>(null);
  const [view, setView] = useState({
    report,
    revision: 0,
    query: "",
    filter: null as Verdict | null,
    page: 1,
  });
  // Re-checking the same text still gives us a new report. Reset the filter
  // and re-key native disclosures together, before showing any of its rows.
  if (view.report !== report) {
    setView({ report, revision: view.revision + 1, query: "", filter: null, page: 1 });
  }

  const { indices, counts, total, searching } = filterClaims(report.claims, view.query, view.filter);
  function search(query: string) {
    setView({ ...view, query, page: 1 });
  }

  const pageCount = Math.ceil(indices.length / PAGE_SIZE);
  const start = (view.page - 1) * PAGE_SIZE;
  const visible = indices.slice(start, start + PAGE_SIZE);
  function step(page: number) {
    // A disabled button drops keyboard focus on the first/last page.
    if (page === 1 || page === pageCount) pageSelect.current?.focus({ preventScroll: true });
    setView({ ...view, page });
  }

  // A missing slot could shift every subsequent page onto the wrong claim.
  const pages =
    Array.isArray(evidence) && evidence.length === report.claims.length
      ? evidence
      : undefined;

  return (
    <div className="flex min-w-0 flex-col gap-3">
      {report.claims.length > PAGE_SIZE && (
        <div className="flex flex-wrap items-center gap-2">
          <label className="flex min-w-0 flex-1 items-center gap-2 text-xs font-medium text-fg sm:max-w-sm">
            <span className="shrink-0">查找声明原文</span>
            <input ref={find} type="text" role="searchbox" autoComplete="off" spellCheck={false}
              className="h-9 min-w-0 flex-1 scroll-mt-20 rounded-md border border-border bg-surface-2 px-2 text-base text-fg placeholder:text-fg-2 focus-visible:outline-2 focus-visible:outline-accent sm:text-sm"
              placeholder="公司、指标或数值" value={view.query}
              onChange={e => search(e.currentTarget.value)}
              onKeyDown={e => {
                if (e.key === "Escape" && !e.nativeEvent.isComposing && view.query) {
                  e.preventDefault();
                  search("");
                }
              }}
            />
          </label>
          {view.query && (
            <Button type="button" size="sm" className="h-9"
              onClick={() => { search(""); find.current?.focus(); }}>
              清除查找
            </Button>
          )}
        </div>
      )}
      <div role="group" aria-label="按判定筛选" className="flex flex-wrap items-center gap-1.5">
        {[null, ...ORDER].map((v) => {
          const count = v ? counts[v] : total;
          const selected = view.filter === v;
          return (
            <Button
              key={v ?? "all"}
              type="button"
              size="sm"
              aria-pressed={selected}
              disabled={!!v && !count && !selected}
              onClick={() => setView({ ...view, filter: v, page: 1 })}
              className={
                selected
                  ? "border-accent bg-accent-soft text-accent underline decoration-2 underline-offset-4"
                  : "border-border text-fg-2"
              }
            >
              {v ? LABEL[v] : "全部"}
              <span className="font-mono tabular-nums">{count}</span>
            </Button>
          );
        })}
      </div>

      {searching && (
        <p role="status" className="text-xs leading-relaxed text-fg-2 tabular-nums">
          {indices.length
            ? `匹配 ${indices.length} 条，保留原序号。查找不影响完整报告。`
            : total ? "当前判定下没有匹配的声明。切换到「全部」可查看其他匹配项。" : "没有匹配的声明，请修改或清除查找内容。"}
        </p>
      )}

      {pageCount > 1 && (
        <nav ref={pager} tabIndex={-1} aria-label="声明分页"
          className="flex scroll-mt-20 flex-wrap items-center justify-between gap-2 border-t border-border pt-3 focus-visible:outline-accent">
          <span role="status" className="text-xs text-fg-2 tabular-nums">
            当前显示 {start + 1}–{start + visible.length} / {indices.length} 条
          </span>
          <div className="flex flex-wrap items-center gap-1.5">
            <Button type="button" size="sm" className="h-9" disabled={view.page === 1}
              onClick={() => step(view.page - 1)}>上一页</Button>
            <select ref={pageSelect} aria-label="选择声明页码" value={view.page}
              className="h-9 rounded-md border border-border bg-surface px-2 text-xs text-fg tabular-nums focus-visible:outline-accent"
              onChange={e => setView({ ...view, page: Number(e.currentTarget.value) })}>
              {Array.from({ length: pageCount }, (_, i) =>
                <option key={i} value={i + 1}>第 {i + 1} 页</option>
              )}
            </select>
            <Button type="button" size="sm" className="h-9" disabled={view.page === pageCount}
              onClick={() => step(view.page + 1)}>下一页</Button>
          </div>
        </nav>
      )}
      <ol className="flex min-w-0 flex-col gap-2.5">
        {visible.map(i => (
          <ClaimRow
            key={`${view.revision}-${i}`}
            index={i + 1}
            claim={report.claims[i]}
            evidence={pages?.[i]}
          />
        ))}
      </ol>
      {pageCount > 1 && (
        <Button type="button" size="sm" className="h-9 self-start"
          onClick={() => {
            if (view.page < pageCount) setView({ ...view, page: view.page + 1 });
            pager.current?.focus({ preventScroll: true });
            pager.current?.scrollIntoView({ block: "start" });
          }}>
          {view.page < pageCount ? "继续到下一页" : "返回分页栏"}
        </Button>
      )}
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
        <p className="mt-1.5 text-xs text-fg-2">无法核对这条声明的证据，请查看下方完整报告。</p>
      ) : null}
    </li>
  );
}
