import { useId, useState } from "react";
import type { VerifyResponse } from "@/lib/auditApi";
import { compareDigest, reportPdfs } from "@/lib/pdfDigest";

export function PdfDigestCheck({ result }: { result: VerifyResponse }) {
  const files = reportPdfs(result);
  if (!files.length) return null;
  return (
    <details className="mt-1 text-xs leading-relaxed text-fg-2">
      <summary className="w-fit cursor-pointer rounded-md py-1.5 font-medium text-accent hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent">
        核对年报 PDF 指纹
      </summary>
      <p>
        从巨潮资讯网下载对应年报，运行 <code>sha256sum 年报.pdf</code>，
        粘贴输出开头的 64 位指纹。仅在本页比对文件指纹，财务结论仍需单独核查。
      </p>
      {files.map(file => <DigestField key={file.label + file.digest} {...file} />)}
    </details>
  );
}

function DigestField({ label, digest }: { label: string; digest: string }) {
  const [input, setInput] = useState("");
  const status = compareDigest(input, digest);
  const feedbackId = useId();
  return (
    <div className="mt-2 rounded-md border border-border-strong p-3">
      <p className="font-medium text-fg tabular-nums">{label} 年度报告 PDF</p>
      <code className="mt-1 block break-all">{digest}</code>
      <input
        type="text"
        aria-label={`${label} 年度报告 PDF 的 SHA-256`}
        aria-invalid={status === "invalid"}
        aria-describedby={feedbackId}
        placeholder="粘贴本地文件的 SHA-256"
        autoComplete="off"
        spellCheck={false}
        value={input}
        onChange={event => setInput(event.target.value)}
        className="mt-2 w-full min-w-0 rounded-md border border-border bg-surface-2 px-2 py-2 font-mono text-base text-fg placeholder:text-fg-2 focus-visible:outline-2 focus-visible:outline-accent sm:text-sm"
      />
      <p id={feedbackId} role="status" className="not-empty:mt-1">
        {status === "invalid" && "请输入完整的 64 位十六进制指纹。"}
        {status === "different" && "文件指纹不同，请检查公司、年度和文件版本。"}
        {status === "match" && <span className="font-medium text-accent">文件指纹相同</span>}
      </p>
    </div>
  );
}
