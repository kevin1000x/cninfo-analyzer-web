import { useMemo, useState } from "react";
import type { CreateJobRequest } from "@/lib/types";
import {
  financialDataInput,
  type FinancialDataMode,
} from "@/lib/financialData";
import { cn } from "@/lib/utils";

const REPORT_TYPES = ["annual", "semi_annual", "quarterly"] as const;
type ReportType = (typeof REPORT_TYPES)[number];

const TNI_MODES = [
  {
    value: "akshare" as const,
    label: "自动获取 AKShare 财务数据",
    hint: "后端将获取年度 ROA 与经营现金流，并在 Supabase 可用时缓存；首次请求可能较慢",
  },
  {
    value: "skip" as const,
    label: "不计算 TNI",
    hint: "只跑情感与可读性，最快",
  },
  {
    value: "examples" as const,
    label: "使用 examples/financial_data.csv",
    hint: "示例财务数据仅含 000001 / 000002 / 600000 / 600036 三年（2020-2022）；其它代码或年份会得到 NaN TNI",
  },
];

const STOCK_CODE_RE = /^\d{6}$/;
const CURRENT_YEAR = new Date().getFullYear();
const MIN_YEAR = 1990;

// examples/financial_data.csv ships with 2020-2022 rows for four stocks.
// Defaulting to that range means the very first submission with TNI=on
// produces real TNI values (≥ 2 observations enable z-score).
const EXAMPLES_TNI_YEARS = { start: 2020, end: 2022 };

interface Props {
  onSubmit(req: CreateJobRequest): Promise<void> | void;
  disabled?: boolean;
}

export function JobForm({ onSubmit, disabled }: Props) {
  const [codesText, setCodesText] = useState("600000");
  const [yearStart, setYearStart] = useState(EXAMPLES_TNI_YEARS.start);
  const [yearEnd, setYearEnd] = useState(EXAMPLES_TNI_YEARS.end);
  const [reportType, setReportType] = useState<ReportType>("annual");
  const [tniMode, setTniMode] = useState<FinancialDataMode>("akshare");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const codes = useMemo(() => parseCodes(codesText), [codesText]);
  const codeError = codes.invalid.length
    ? `不是 6 位数字代码：${codes.invalid.slice(0, 3).join(", ")}`
    : codes.valid.length === 0
      ? "至少填一个 6 位股票代码"
      : null;

  const yearRangeError =
    yearStart > yearEnd
      ? "起始年不能晚于结束年"
      : yearStart < MIN_YEAR || yearEnd > CURRENT_YEAR + 1
        ? `年份必须在 ${MIN_YEAR} 与 ${CURRENT_YEAR + 1} 之间`
        : null;

  const years = useMemo(() => {
    if (yearRangeError) return [];
    const out: number[] = [];
    for (let y = yearStart; y <= yearEnd; y++) out.push(y);
    return out;
  }, [yearStart, yearEnd, yearRangeError]);

  const totalTasks = codes.valid.length * years.length;
  const overLimit = totalTasks > 100;

  const canSubmit =
    !disabled &&
    !submitting &&
    !codeError &&
    !yearRangeError &&
    !overLimit &&
    codes.valid.length > 0 &&
    years.length > 0;

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!canSubmit) return;

    const req: CreateJobRequest = {
      company_codes: codes.valid,
      years,
      report_types: [reportType],
      ...financialDataInput(tniMode),
    };

    setSubmitting(true);
    setError(null);
    try {
      await onSubmit(req);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <form
      onSubmit={handleSubmit}
      className="flex flex-col gap-5 rounded-xl border border-zinc-200 bg-white p-6 shadow-sm dark:border-zinc-800 dark:bg-zinc-900"
    >
      <Field
        label="股票代码"
        hint="多个代码用空格、逗号或换行分隔；每个必须是 6 位数字"
        error={codeError}
      >
        <textarea
          rows={3}
          value={codesText}
          onChange={(e) => setCodesText(e.target.value)}
          placeholder="600000  600519"
          spellCheck={false}
          className={cn(
            "w-full rounded-md border bg-transparent px-3 py-2 font-mono text-sm",
            "border-zinc-300 focus:border-zinc-900 focus:outline-none",
            "dark:border-zinc-700 dark:focus:border-zinc-300",
            codeError && "border-red-500 focus:border-red-500",
          )}
        />
        <div className="text-xs text-zinc-500">
          已识别 <strong>{codes.valid.length}</strong> 个；
          {codes.invalid.length > 0 && (
            <span className="text-red-500">
              已忽略 {codes.invalid.length} 个非法
            </span>
          )}
        </div>
      </Field>

      <Field label="年份范围" error={yearRangeError}>
        <div className="flex items-center gap-2 text-sm">
          <YearInput value={yearStart} onChange={setYearStart} />
          <span className="text-zinc-500">至</span>
          <YearInput value={yearEnd} onChange={setYearEnd} />
          <span className="ml-2 text-xs text-zinc-500">
            共 {years.length} 年
          </span>
        </div>
      </Field>

      <Field label="报告类型">
        <div className="flex gap-2">
          {REPORT_TYPES.map((rt) => (
            <button
              type="button"
              key={rt}
              onClick={() => setReportType(rt)}
              className={cn(
                "rounded-md border px-3 py-1.5 text-sm transition-colors",
                reportType === rt
                  ? "border-zinc-900 bg-zinc-900 text-white dark:border-zinc-100 dark:bg-zinc-100 dark:text-zinc-900"
                  : "border-zinc-300 hover:border-zinc-500 dark:border-zinc-700 dark:hover:border-zinc-500",
              )}
            >
              {rt}
            </button>
          ))}
        </div>
      </Field>

      <Field label="TNI 计算">
        <div className="flex flex-col gap-2">
          {TNI_MODES.map((m) => (
            <label
              key={m.value}
              className={cn(
                "flex cursor-pointer items-start gap-3 rounded-md border p-3 transition-colors",
                tniMode === m.value
                  ? "border-zinc-900 bg-zinc-50 dark:border-zinc-300 dark:bg-zinc-800/40"
                  : "border-zinc-200 hover:border-zinc-400 dark:border-zinc-800 dark:hover:border-zinc-600",
              )}
            >
              <input
                type="radio"
                name="tni"
                checked={tniMode === m.value}
                onChange={() => setTniMode(m.value)}
                className="mt-1"
              />
              <div className="text-sm">
                <div className="font-medium">{m.label}</div>
                <div className="text-xs text-zinc-500">{m.hint}</div>
              </div>
            </label>
          ))}
        </div>
      </Field>

      <div className="flex items-center justify-between">
        <div className="text-xs text-zinc-500">
          总任务数：<strong>{totalTasks}</strong>
          {overLimit && (
            <span className="ml-2 text-red-500">超过上限 100，请缩小范围</span>
          )}
        </div>
        <button
          type="submit"
          disabled={!canSubmit}
          className={cn(
            "rounded-md px-4 py-2 text-sm font-medium transition-colors",
            "bg-zinc-900 text-white hover:bg-zinc-700",
            "disabled:cursor-not-allowed disabled:bg-zinc-300",
            "dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-300 dark:disabled:bg-zinc-700 dark:disabled:text-zinc-500",
          )}
        >
          {submitting ? "提交中…" : "提交任务"}
        </button>
      </div>

      {error && (
        <div className="rounded-md border border-red-300 bg-red-50 p-3 text-sm text-red-700 dark:border-red-900 dark:bg-red-950 dark:text-red-300">
          {error}
        </div>
      )}
    </form>
  );
}

function Field({
  label,
  hint,
  error,
  children,
}: {
  label: string;
  hint?: string;
  error?: string | null;
  children: React.ReactNode;
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-baseline justify-between">
        <label className="text-sm font-medium">{label}</label>
        {hint && <span className="text-xs text-zinc-500">{hint}</span>}
      </div>
      {children}
      {error && <div className="text-xs text-red-500">{error}</div>}
    </div>
  );
}

function YearInput({
  value,
  onChange,
}: {
  value: number;
  onChange(v: number): void;
}) {
  return (
    <input
      type="number"
      value={value}
      onChange={(e) => onChange(parseInt(e.target.value, 10) || value)}
      min={MIN_YEAR}
      max={CURRENT_YEAR + 1}
      className="w-24 rounded-md border border-zinc-300 bg-transparent px-2 py-1.5 font-mono text-sm focus:border-zinc-900 focus:outline-none dark:border-zinc-700 dark:focus:border-zinc-300"
    />
  );
}

function parseCodes(raw: string): { valid: string[]; invalid: string[] } {
  const tokens = raw.split(/[\s,;\n]+/).filter(Boolean);
  const valid: string[] = [];
  const invalid: string[] = [];
  const seen = new Set<string>();
  for (const tok of tokens) {
    if (STOCK_CODE_RE.test(tok)) {
      if (!seen.has(tok)) {
        seen.add(tok);
        valid.push(tok);
      }
    } else {
      invalid.push(tok);
    }
  }
  return { valid, invalid };
}
