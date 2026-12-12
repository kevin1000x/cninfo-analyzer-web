import { useRef, useState } from "react";
import { auditLink } from "@/lib/auditLink";
import { Button } from "@/components/ui";
import { CopyTextButton } from "./CopyTextButton";

export function ReplayLink({ text }: { text: string }) {
  const [link, setLink] = useState<string | null>();
  const original = useRef<HTMLPreElement>(null);
  return (
    <section aria-label="复算链接" className="border-b border-border bg-surface-2 px-4 py-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="min-w-0 flex-1 text-xs leading-relaxed text-fg-2">
          链接包含输入原文。请确认内容可公开，接收方打开后需自行核查。
        </p>
        <Button type="button" size="sm" className="h-9"
          onClick={() => setLink(link ? undefined : auditLink(window.location.href, text))}>
          {link ? "收起复算链接" : "生成复算链接"}
        </Button>
      </div>
      {link === null && <p role="alert" className="mt-2 text-xs text-fg-2">原文无法完整编码，请复制完整报告。</p>}
      {link && (
        <div className="mt-2 space-y-2">
          <pre ref={original} aria-label="复算链接原文" tabIndex={0}
            className="log-scroll max-h-24 overflow-auto rounded-md border border-border bg-surface p-2 font-mono text-xs leading-relaxed whitespace-pre-wrap text-fg-2 wrap-anywhere focus-visible:ring-2 focus-visible:ring-accent/50">
            {link}
          </pre>
          <p className="text-xs leading-relaxed text-fg-2">
            复算使用接收方当前的数据、指标定义和模型配置，结果可能变化。链接较长时请确认已完整复制。
          </p>
          <CopyTextButton label="复制复算链接" text={link} original={original} />
        </div>
      )}
    </section>
  );
}
