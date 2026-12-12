import { useState } from "react";
import { Button } from "@/components/ui";
import { downloadReport } from "./downloadReport";

export function DownloadReportButton({ page }: { page: string }) {
  const [failed, setFailed] = useState(false);
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button type="button" size="sm" className="h-9" title="UTF-8 纯文本（.txt）"
        onClick={() => setFailed(!downloadReport(page))}>
        下载完整报告
        <span aria-hidden="true" className="font-mono text-[11px] text-fg-2">TXT</span>
      </Button>
      {failed && <span role="alert" className="text-xs text-fg-2">无法启动下载，请复制完整报告。</span>}
    </div>
  );
}
