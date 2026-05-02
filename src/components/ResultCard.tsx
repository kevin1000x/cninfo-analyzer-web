import { useState } from "react";
import { downloadResult } from "@/lib/api";

interface Props {
  jobId: string;
  rows: number;
  resultPath: string | null;
  onReset(): void;
}

export function ResultCard({ jobId, rows, resultPath, onReset }: Props) {
  const [downloading, setDownloading] = useState(false);
  const [downloadError, setDownloadError] = useState<string | null>(null);

  async function handleDownload() {
    setDownloading(true);
    setDownloadError(null);
    try {
      await downloadResult(jobId);
    } catch (err) {
      setDownloadError(err instanceof Error ? err.message : String(err));
    } finally {
      setDownloading(false);
    }
  }

  return (
    <div className="flex flex-col gap-4 rounded-xl border border-emerald-300 bg-emerald-50 p-6 shadow-sm dark:border-emerald-900 dark:bg-emerald-950">
      <div>
        <div className="text-sm font-medium text-emerald-900 dark:text-emerald-100">
          ✓ 任务完成
        </div>
        <div className="mt-1 text-xs text-emerald-700 dark:text-emerald-300">
          {rows} 条观测；结果文件：{" "}
          <code className="font-mono">{resultPath ?? "(无)"}</code>
        </div>
        {rows < 2 && (
          <div className="mt-2 text-xs text-amber-700 dark:text-amber-400">
            注意：z-score 标准化需要 ≥ 2 条观测，单条结果中 TNI 列会是 nan
          </div>
        )}
      </div>

      <div className="flex flex-wrap gap-2">
        <button
          onClick={handleDownload}
          disabled={downloading}
          className="rounded-md bg-emerald-600 px-4 py-2 text-sm font-medium text-white hover:bg-emerald-700 disabled:cursor-not-allowed disabled:bg-emerald-300"
        >
          {downloading ? "下载中…" : "下载 xlsx"}
        </button>
        <button
          onClick={onReset}
          className="rounded-md border border-zinc-400 bg-white px-4 py-2 text-sm font-medium hover:border-zinc-600 dark:border-zinc-600 dark:bg-zinc-900 dark:hover:border-zinc-400"
        >
          新任务
        </button>
      </div>

      {downloadError && (
        <div className="rounded-md border border-red-300 bg-red-50 p-3 text-sm text-red-700 dark:border-red-900 dark:bg-red-950 dark:text-red-300">
          {downloadError}
        </div>
      )}
    </div>
  );
}
