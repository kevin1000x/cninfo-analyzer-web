import { useEffect, useRef, useState } from "react";
import type { JobEvent, JobStatus } from "@/lib/types";
import { ApiError, cancelJob, streamUrl } from "@/lib/api";
import { advanceEventId } from "@/lib/sse";
import { cn } from "@/lib/utils";

interface Props {
  jobId: string;
  onTerminal(status: "done" | "error", payload: JobEvent): void;
}

interface RenderEvent {
  key: number;
  event: JobEvent;
}

const PHASE_RE = /PHASE\s+(\d+):\s*(.+)/;
const SEPARATOR_RE = /^={5,}$/;

// The parent renders this component with `key={jobId}`, so a job change
// remounts and re-initializes state. That means the SSE-open effect below
// can stay reset-free — it never has to clear out a previous job's events.
export function StreamView({ jobId, onTerminal }: Props) {
  const [events, setEvents] = useState<RenderEvent[]>([]);
  const [status, setStatus] = useState<JobStatus>("pending");
  const [streamError, setStreamError] = useState<string | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const [cancelError, setCancelError] = useState<string | null>(null);
  const seq = useRef(0);
  // Watermark for SSE dedupe. Scoped to the component instance, which is
  // scoped to the job (the parent renders with `key={jobId}`), so it survives
  // the reconnects it has to filter and resets with the job it belongs to.
  const lastEventId = useRef(0);
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const url = streamUrl(jobId);
    const es = new EventSource(url);

    const push = (event: JobEvent) => {
      setEvents((prev) => [...prev, { key: seq.current++, event }]);
    };

    const handler = (raw: MessageEvent<string>, fallbackType: string) => {
      // EventSource replays the whole history on every auto-reconnect.
      const nextId = advanceEventId(raw.lastEventId, lastEventId.current);
      if (nextId === null) return;
      lastEventId.current = nextId;

      try {
        const data = JSON.parse(raw.data) as JobEvent;
        push(data);
        if (data.type === "status") setStatus(data.status as JobStatus);
        if (data.type === "done") {
          setStatus("done");
          onTerminal("done", data);
        }
        if (data.type === "error") {
          setStatus("error");
          onTerminal("error", data);
        }
        if (data.type === "eof") es.close();
      } catch {
        push({
          type: "log",
          level: "WARN",
          message: `unparsed ${fallbackType}: ${raw.data}`,
          module: "frontend",
          ts: new Date().toISOString(),
        });
      }
    };

    // sse-starlette delivers each custom event name as a separate type to
    // addEventListener. The native 'error' channel and our server-emitted
    // 'error' event collide on the type signature; we accept Event and
    // narrow to MessageEvent via duck-typing (presence of `data`).
    const wrap = (fallbackType: string) => (e: Event) => {
      if ("data" in e && typeof (e as MessageEvent<string>).data === "string") {
        handler(e as MessageEvent<string>, fallbackType);
      }
    };
    es.addEventListener("status", wrap("status"));
    es.addEventListener("log", wrap("log"));
    es.addEventListener("done", wrap("done"));
    es.addEventListener("error", wrap("error"));
    es.addEventListener("eof", wrap("eof"));

    es.onerror = () => {
      // EventSource auto-reconnects on transient drops; surface persistent
      // errors only when the connection is fully closed.
      if (es.readyState === EventSource.CLOSED) {
        setStreamError("SSE 连接已关闭");
      }
    };

    return () => es.close();
  }, [jobId, onTerminal]);

  // auto-scroll on new events
  useEffect(() => {
    const el = containerRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [events.length]);

  const handleCancel = async () => {
    setCancelling(true);
    setCancelError(null);
    try {
      await cancelJob(jobId);
      // Nothing to update: the terminal `cancelled` status arrives over the
      // open SSE stream, and setting it here would race that event.
    } catch (err) {
      setCancelError(
        err instanceof ApiError
          ? `取消被拒绝（${err.status}）：任务可能已经结束`
          : "取消请求失败",
      );
    } finally {
      setCancelling(false);
    }
  };

  const active = status === "pending" || status === "running";

  return (
    <div className="flex flex-col gap-3 rounded-xl border border-zinc-200 bg-white shadow-sm dark:border-zinc-800 dark:bg-zinc-900">
      <header className="flex items-center justify-between border-b border-zinc-200 px-4 py-2 text-sm dark:border-zinc-800">
        <div className="flex items-center gap-2">
          <StatusDot status={status} />
          <span className="font-medium">任务 {jobId.slice(0, 8)}</span>
          <span className="text-xs text-zinc-500">{events.length} 条事件</span>
        </div>
        <div className="flex items-center gap-3">
          {streamError && (
            <span className="text-xs text-red-500">{streamError}</span>
          )}
          {cancelError && (
            <span className="text-xs text-amber-600 dark:text-amber-400">
              {cancelError}
            </span>
          )}
          {active && (
            <button
              onClick={() => void handleCancel()}
              disabled={cancelling}
              className="rounded-md border border-zinc-300 px-2 py-0.5 text-xs font-medium text-zinc-700 hover:border-red-400 hover:text-red-600 disabled:opacity-50 dark:border-zinc-700 dark:text-zinc-300 dark:hover:border-red-700 dark:hover:text-red-400"
            >
              {cancelling ? "取消中…" : "取消任务"}
            </button>
          )}
        </div>
      </header>

      <div
        ref={containerRef}
        className="max-h-[60vh] overflow-y-auto px-4 pb-4 font-mono text-xs leading-relaxed"
      >
        {events.length === 0 && (
          <div className="py-8 text-center text-zinc-400">
            连接中…（如刚刷新页面，后端正在 replay 历史事件）
          </div>
        )}
        {events.map(({ key, event }) => (
          <EventRow key={key} event={event} />
        ))}
      </div>
    </div>
  );
}

function StatusDot({ status }: { status: JobStatus }) {
  const color =
    status === "running"
      ? "bg-amber-500 animate-pulse"
      : status === "done"
        ? "bg-emerald-500"
        : status === "error"
          ? "bg-red-500"
          : status === "cancelled"
            ? "bg-zinc-500"
            : "bg-zinc-400";
  return (
    <span
      className={cn("h-2.5 w-2.5 rounded-full", color)}
      aria-label={status}
    />
  );
}

function EventRow({ event }: { event: JobEvent }) {
  if (event.type === "log") {
    const phaseMatch = event.message.match(PHASE_RE);
    const isSeparator = SEPARATOR_RE.test(event.message);
    if (isSeparator) {
      return <div className="my-1 border-t border-zinc-200 dark:border-zinc-800" />;
    }
    if (phaseMatch) {
      return (
        <div className="my-2 font-semibold text-zinc-900 dark:text-zinc-100">
          → PHASE {phaseMatch[1]}: {phaseMatch[2]}
        </div>
      );
    }
    return (
      <div
        className={cn(
          "py-0.5",
          event.level === "WARNING" && "text-amber-600 dark:text-amber-400",
          event.level === "ERROR" && "text-red-600 dark:text-red-400",
          event.level !== "WARNING" &&
            event.level !== "ERROR" &&
            "text-zinc-700 dark:text-zinc-300",
        )}
      >
        <span className="text-zinc-400">[{event.module}]</span>{" "}
        {event.message}
      </div>
    );
  }
  if (event.type === "status") {
    return (
      <div className="py-0.5 text-blue-600 dark:text-blue-400">
        ● status → {event.status}
      </div>
    );
  }
  if (event.type === "done") {
    return (
      <div className="py-1 font-medium text-emerald-600 dark:text-emerald-400">
        ✓ done — rows={event.rows}, result={event.result_path}
      </div>
    );
  }
  if (event.type === "error") {
    return (
      <div className="py-1 font-medium text-red-600 dark:text-red-400">
        ✗ error — {event.error}
      </div>
    );
  }
  return null;
}
