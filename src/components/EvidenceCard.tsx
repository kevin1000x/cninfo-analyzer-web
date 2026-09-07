import { Chip } from "@/components/ui";
import type { AnswerResponse } from "@/lib/auditApi";

interface Props {
  result: AnswerResponse;
}

/*
 * The working-paper header: an index into the answer, not a retelling of it.
 *
 * Every value here is copied verbatim out of the JSON — the figure, the metric
 * id, the definition version, the refusal code. Nothing is paraphrased and
 * nothing is summarised, because the one human-readable contract for an answer
 * lives server-side (`render_answer`). A second, prettier rendering in the
 * browser would be a version nobody has reviewed.
 */

export function EvidenceCard({ result }: Props) {
  const { answer, page, coverage_note } = result;
  const refused = answer.refused && answer.refusal !== null;

  return (
    <article className="overflow-hidden rounded-[10px] border border-border bg-surface shadow-[var(--shadow-panel)]">
      <header
        className={`border-b px-4 py-3.5 ${
          refused ? "border-amber-500/25 bg-amber-500/[0.06]" : "border-border"
        }`}
      >
        {refused ? (
          <RefusalHead result={result} />
        ) : (
          <ValueHead result={result} />
        )}
      </header>

      {coverage_note ? (
        <div className="border-b border-border px-4 py-3 text-[13px] leading-relaxed text-fg-2 text-pretty">
          {coverage_note}
        </div>
      ) : null}

      <div className="px-4 py-3.5">
        <h3 className="text-xs font-medium tracking-widest text-fg-4 uppercase">
          证据链
        </h3>
        {/*
          Verbatim server output. `whitespace-pre-wrap` keeps the server's own
          line breaks and indentation — they carry the structure, and re-flowing
          the text here would destroy the alignment it uses to show nesting.
        */}
        <pre className="log-scroll mt-2.5 max-h-[32rem] overflow-auto rounded-md border border-border bg-surface-2 p-3 font-mono text-xs leading-[1.75] whitespace-pre-wrap text-fg-2">
          {page}
        </pre>
      </div>
    </article>
  );
}

function ValueHead({ result }: Props) {
  const { answer } = result;
  return (
    <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1.5">
      {/* The focal point of the view. Everything else is demoted. */}
      {/*
        break-all + 窄屏降档：这个数有 30 位，375px 下 28px 字号要 483px 宽，
        会被卡片的 overflow-hidden 裁掉 —— 而它是整页的焦点，裁掉等于把答案藏起来。
        又不能四舍五入：服务端给多少就是多少。⇒ 让它换行。
      */}
      <span className="font-mono text-[22px] leading-tight font-semibold tracking-tight break-all text-fg tabular-nums sm:text-[28px] sm:leading-none">
        {answer.value}
      </span>
      <span className="font-mono text-xs text-fg-3">{answer.metric_id}</span>
      {answer.metric_version !== null ? (
        <Chip tone="neutral">口径 v{answer.metric_version}</Chip>
      ) : null}
      <span className="ml-auto font-mono text-xs text-fg-3 tabular-nums">
        {answer.entity} · {answer.period}
      </span>
    </div>
  );
}

function RefusalHead({ result }: Props) {
  const r = result.answer.refusal;
  if (!r) return null;
  return (
    <div>
      <div className="flex flex-wrap items-center gap-2">
        {/*
          A refusal gets the same typographic weight as an answer, because
          "we won't give you a number, and here is why" is the behaviour this
          product is actually selling — it is a correct outcome, not an error.
        */}
        <span className="text-base font-semibold text-fg">没有给出数字</span>
        <Chip tone="warn" className="font-mono">
          {r.code}
        </Chip>
        <span className="text-xs text-fg-3">{r.code_meaning}</span>
      </div>
      <p className="mt-2 text-[13px] leading-relaxed text-fg-2 text-pretty">
        {r.detail}
      </p>
    </div>
  );
}
