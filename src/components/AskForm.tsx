import { useId, useRef, useState } from "react";
import { Button } from "@/components/ui";

interface Props {
  value: string;
  onChange(v: string): void;
  onSubmit(q: string): void;
  busy: boolean;
  /** Server-side cap, mirrored here so the counter matches what gets rejected. */
  maxBytes: number;
  /*
   * Copy is a prop, not a constant, because this form now serves an entry that
   * takes either a question or a pasted conclusion (`D-041`). Hard-coding
   * "问一个问题" there would tell the reader the box does less than it does.
   */
  label?: string;
  placeholder?: string;
  submitLabel?: string;
  busyLabel?: string;
  emptyHint?: string;
  hint?: string;
  rows?: number;
  inputRef?: React.RefObject<HTMLTextAreaElement | null>;
  examples?: ReadonlyArray<{ label: string; text: string }>;
}

const encoder = new TextEncoder();

export function AskForm({
  value,
  onChange,
  onSubmit,
  busy,
  maxBytes,
  label = "问一个问题",
  placeholder = "例如：600519 2023 年的资产负债率是多少…",
  submitLabel = "提问",
  busyLabel = "正在算…",
  emptyHint = "先写一个问题，再点提问。",
  hint = "只接受一个问题字符串 —— 没有文件上传，不收你自己的财务数据",
  rows = 2,
  inputRef,
  examples,
}: Props) {
  const id = useId();
  const [attempted, setAttempted] = useState(false);
  const localRef = useRef<HTMLTextAreaElement>(null);
  const ref = inputRef ?? localRef;

  // Bytes, not characters: the server's limit is on UTF-8 bytes and a Chinese
  // question is 3 bytes per character. A character counter would tell the
  // reader they have room when they don't.
  const bytes = encoder.encode(value).length;
  const tooLong = bytes > maxBytes;
  const empty = value.trim() === "";
  const invalid = tooLong || (attempted && empty);

  function submit(e: React.FormEvent) {
    e.preventDefault();
    setAttempted(empty);
    if (empty || tooLong || busy) {
      // The submit button stays enabled and this refuses instead (DESIGN.md
      // § 状态清单). A disabled button gives no reason: you click, nothing
      // happens, and there is nothing to read. Focusing the field puts the
      // cursor where the fix is; the hint says what is wrong.
      ref.current?.focus();
      return;
    }
    onSubmit(value);
  }

  function fill(text: string) {
    setAttempted(false);
    onChange(text);
    ref.current?.focus();
  }

  return (
    <form
      onSubmit={submit}
      className="flex flex-col gap-3 rounded-[10px] border border-border bg-surface p-4 shadow-[var(--shadow-panel)]"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <label htmlFor={id} className="text-sm font-semibold text-fg">
          {label}
        </label>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          disabled={!value}
          onClick={() => fill("")}
        >
          清空
        </Button>
      </div>

      <textarea
        id={id}
        name="conclusion"
        autoComplete="off"
        spellCheck={false}
        ref={ref}
        rows={rows}
        value={value}
        onChange={(e) => {
          setAttempted(false);
          onChange(e.currentTarget.value);
        }}
        onKeyDown={(e) => {
          if (e.key !== "Enter" || (!e.ctrlKey && !e.metaKey) || e.nativeEvent.isComposing) return;
          e.preventDefault();
          if (!busy && !e.repeat) e.currentTarget.form?.requestSubmit();
        }}
        aria-keyshortcuts="Control+Enter Meta+Enter"
        aria-invalid={invalid}
        aria-describedby={`${id}-hint ${id}-count`}
        placeholder={placeholder}
        className={`w-full resize-y scroll-mt-20 rounded-md border bg-surface-2 px-3 py-2.5 text-base leading-relaxed text-fg placeholder:text-fg-3 focus-visible:ring-2 focus-visible:ring-accent/50 focus-visible:outline-none sm:text-sm ${
          invalid ? "border-red-500/60" : "border-border-strong"
        }`}
      />

      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 text-xs text-fg-2">
        <span
          id={`${id}-hint`}
          aria-live="polite"
          className={invalid ? "text-red-600 dark:text-red-400" : ""}
        >
          {tooLong
            ? `超出 ${bytes - maxBytes} 字节，请删减后再提交。`
            : invalid
              ? emptyHint
              : hint}
        </span>
        <span id={`${id}-count`} className="font-mono tabular-nums">
          {bytes} / {maxBytes} 字节
        </span>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-3">
        {examples?.length ? (
          <div role="group" aria-label="填入示例" className="flex flex-wrap items-center gap-2">
            <span className="text-xs text-fg-2">填入示例</span>
            {examples.map((example) => (
              <Button
                type="button"
                size="sm"
                key={example.label}
                className="h-9 sm:h-8"
                onClick={() => fill(example.text)}
              >
                {example.label}
              </Button>
            ))}
          </div>
        ) : null}
        <div className="ml-auto flex items-center gap-3">
          <span className="hidden font-mono text-xs text-fg-2 sm:inline">Ctrl / ⌘ + Enter</span>
          <Button type="submit" variant="primary" disabled={busy}>
            {busy ? busyLabel : submitLabel}
          </Button>
        </div>
      </div>
    </form>
  );
}
