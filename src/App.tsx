import { useCallback, useEffect, useState } from "react";
import { JobForm } from "@/components/JobForm";
import { StreamView } from "@/components/StreamView";
import { ResultCard } from "@/components/ResultCard";
import { createJob, getJob } from "@/lib/api";
import { loadActiveJobId, saveActiveJobId } from "@/lib/jobStore";
import type { CreateJobRequest, JobEvent } from "@/lib/types";

interface FinalState {
  status: "done" | "error";
  rows: number;
  resultPath: string | null;
  error: string | null;
}

function App() {
  const [jobId, setJobId] = useState<string | null>(null);
  // Lazy init: if no stored id, we're already in the "boot complete" state
  // and the effect below has nothing to do — no synchronous setState in an
  // effect body. The async fetch path still flips this to true via setState
  // in an awaited callback, which is fine.
  const [bootChecked, setBootChecked] = useState<boolean>(
    () => !loadActiveJobId(),
  );
  const [final, setFinal] = useState<FinalState | null>(null);

  // On first render, see if we left a job behind in localStorage. Verify
  // the backend still knows about it before reattaching the stream;
  // if the server restarted, drop the stale id silently.
  useEffect(() => {
    const stored = loadActiveJobId();
    if (!stored) return;
    let cancelled = false;

    void (async () => {
      try {
        const snap = await getJob(stored);
        if (cancelled) return;
        setJobId(snap.id);
        if (snap.status === "done" && snap.result_path) {
          setFinal({
            status: "done",
            rows: 0, // populated when SSE replays the done event
            resultPath: snap.result_path,
            error: null,
          });
        } else if (snap.status === "error") {
          setFinal({
            status: "error",
            rows: 0,
            resultPath: null,
            error: snap.error,
          });
        }
      } catch {
        saveActiveJobId(null);
      } finally {
        if (!cancelled) setBootChecked(true);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, []);

  const handleSubmit = useCallback(async (req: CreateJobRequest) => {
    const resp = await createJob(req);
    saveActiveJobId(resp.job_id);
    setJobId(resp.job_id);
    setFinal(null);
  }, []);

  const handleTerminal = useCallback(
    (_status: "done" | "error", payload: JobEvent) => {
      if (payload.type === "done") {
        setFinal({
          status: "done",
          rows: payload.rows,
          resultPath: payload.result_path,
          error: null,
        });
      } else if (payload.type === "error") {
        setFinal({
          status: "error",
          rows: 0,
          resultPath: null,
          error: payload.error,
        });
      }
    },
    [],
  );

  const handleReset = useCallback(() => {
    saveActiveJobId(null);
    setJobId(null);
    setFinal(null);
  }, []);

  if (!bootChecked) {
    return null;
  }

  return (
    <div className="mx-auto w-full max-w-4xl px-4 py-8">
      <header className="mb-8 flex items-baseline justify-between">
        <div>
          <h1 className="text-2xl font-semibold">cninfo-analyzer</h1>
          <p className="text-sm text-zinc-500">
            巨潮年报情感 + TNI 创新度分析
          </p>
        </div>
        {jobId && (
          <button
            onClick={handleReset}
            className="text-xs text-zinc-500 underline hover:text-zinc-900 dark:hover:text-zinc-100"
          >
            重置
          </button>
        )}
      </header>

      {!jobId && <JobForm onSubmit={handleSubmit} />}

      {jobId && (
        <div className="flex flex-col gap-4">
          <StreamView key={jobId} jobId={jobId} onTerminal={handleTerminal} />
          {final?.status === "done" && (
            <ResultCard
              jobId={jobId}
              rows={final.rows}
              resultPath={final.resultPath}
              onReset={handleReset}
            />
          )}
          {final?.status === "error" && (
            <div className="rounded-xl border border-red-300 bg-red-50 p-6 dark:border-red-900 dark:bg-red-950">
              <div className="text-sm font-medium text-red-900 dark:text-red-100">
                ✗ 任务失败
              </div>
              <pre className="mt-2 whitespace-pre-wrap text-xs text-red-700 dark:text-red-300">
                {final.error}
              </pre>
              <button
                onClick={handleReset}
                className="mt-3 rounded-md border border-zinc-400 bg-white px-3 py-1.5 text-xs font-medium hover:border-zinc-600 dark:border-zinc-600 dark:bg-zinc-900 dark:hover:border-zinc-400"
              >
                新任务
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export default App;
