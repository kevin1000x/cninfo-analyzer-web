import { useEffect, useId, useRef, useState } from "react";
import { CopyTextButton } from "@/components/CopyTextButton";
import { Button } from "@/components/ui";
import { AuditApiError, getMetricExplanation, type MetricDefinition } from "@/lib/auditApi";

type State = { loading: true } | { error: string } | { page: string };

/** Only the disclosure sends a request. The picker keys it by definition and
 * unmounts it on search, selection change or closing the catalog. */
export function MetricExplanation({ metric }: { metric: MetricDefinition }) {
  const panel = useId();
  const toggle = useRef<HTMLButtonElement>(null);
  const original = useRef<HTMLPreElement>(null);
  const pending = useRef<AbortController | null>(null);
  const [state, setState] = useState<State | null>(null);

  useEffect(() => () => pending.current?.abort(), []);

  async function read() {
    const ctl = new AbortController();
    pending.current = ctl;
    setState({ loading: true });
    try {
      const page = await getMetricExplanation(metric, ctl.signal);
      if (!ctl.signal.aborted) setState({ page });
    } catch (error) {
      if (!ctl.signal.aborted) {
        const status = error instanceof AuditApiError ? error.status : null;
        setState({
          error: status === 404 || status === 502
            ? "未取得与所选指标及版本对应的完整口径。"
            : "未能读取指标口径，请稍后重试。",
        });
      }
    }
  }

  function close() {
    pending.current?.abort();
    setState(null);
    toggle.current?.focus();
  }

  return (
    <div className="mt-2" onKeyDown={event => {
      if (state && event.key === "Escape") close();
    }}>
      <div className="flex flex-wrap items-center gap-2">
        <button
          ref={toggle}
          type="button"
          aria-expanded={state !== null}
          aria-controls={panel}
          onClick={state ? close : read}
          className="h-9 cursor-pointer rounded-md text-[13px] font-medium text-accent hover:underline focus-visible:outline-2 focus-visible:outline-accent"
        >
          {state ? "收起指标口径" : "查看指标口径"}
        </button>
        {state && "page" in state && (
          <CopyTextButton label="复制指标口径" text={state.page} original={original} />
        )}
      </div>
      <p role="status" className={state && "loading" in state ? "text-xs text-fg-2" : "sr-only"}>
        {state && "loading" in state && "正在读取指标口径…"}
        {state && "page" in state && "指标口径已载入"}
      </p>
      <div id={panel} hidden={!state} className="mt-1 text-xs leading-relaxed text-fg-2">
        {state && "error" in state && (
          <div className="flex flex-wrap items-center gap-2">
            <p role="alert" className="wrap-anywhere">{state.error}</p>
            <Button type="button" size="sm" className="h-9" onClick={() => {
              toggle.current?.focus({ preventScroll: true });
              void read();
            }}>重新读取口径</Button>
          </div>
        )}
        {state && "page" in state && (
          <pre ref={original} tabIndex={0} role="region" aria-label="指标口径原文"
            className="log-scroll max-h-96 overflow-auto rounded-md border border-border bg-surface-2 p-3 font-mono text-[13px] leading-[1.75] whitespace-pre-wrap text-fg wrap-anywhere focus-visible:outline-2 focus-visible:outline-accent">
            {state.page}
          </pre>
        )}
      </div>
    </div>
  );
}
