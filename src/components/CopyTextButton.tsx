import { useEffect, useState, type RefObject } from "react";
import { Button } from "@/components/ui";

interface Props {
  label: string;
  text: string;
  original: RefObject<HTMLPreElement | null>;
}

/** Each button copies its server string and can only select its own original. */
export function CopyTextButton({ label, text, original }: Props) {
  const [state, setState] = useState<"idle" | "copying" | "done" | "manual">("idle");
  useEffect(() => {
    if (state === "done") {
      const timer = setTimeout(() => setState("idle"), 5000);
      return () => clearTimeout(timer);
    }
    const pre = original.current;
    if (state !== "manual" || !pre) return;

    // The page has just one selection, even with several disclosures open.
    const clear = () => setState("idle");
    const checkSelection = () => {
      const selection = window.getSelection();
      if (!selection?.rangeCount || !pre.contains(selection.anchorNode) ||
          !pre.contains(selection.focusNode) || selection.getRangeAt(0).toString() !== text) {
        clear();
      }
    };
    pre.addEventListener("blur", clear);
    document.addEventListener("selectionchange", checkSelection);
    return () => {
      pre.removeEventListener("blur", clear);
      document.removeEventListener("selectionchange", checkSelection);
    };
  }, [state, original, text]);

  async function copy(event: React.MouseEvent<HTMLButtonElement>) {
    if (state === "copying") return;
    const button = event.currentTarget;
    // Pointer clicks don't focus buttons on all browsers. Keep keyboard focus
    // during the write so we can tell when the reader has moved on.
    button.focus({ preventScroll: true });
    setState("copying");
    try {
      await navigator.clipboard.writeText(text);
      setState(document.activeElement === button ? "done" : "idle");
    } catch {
      const pre = original.current;
      if (!pre || document.activeElement !== button || pre.closest("details:not([open])")) {
        setState("idle");
        return;
      }
      pre.focus();
      window.getSelection()?.selectAllChildren(pre);
      setState("manual");
    }
  }

  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button
        type="button"
        size="sm"
        className="h-9 aria-disabled:cursor-wait aria-disabled:opacity-50"
        onClick={copy}
        aria-disabled={state === "copying"}
      >
        {label}
      </Button>
      <span role="status" className="text-xs text-fg-2">
        {state === "copying" && "正在复制…"}
        {state === "done" && "已复制"}
        {state === "manual" && "无法自动复制，请手动复制选中的原文。"}
      </span>
    </div>
  );
}
