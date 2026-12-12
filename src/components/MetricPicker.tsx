import { useId, useState } from "react";
import { Button, Chip } from "@/components/ui";
import { MetricExplanation } from "@/components/MetricExplanation";
import type { byCompany, MetricDefinition } from "@/lib/auditApi";

interface Props {
  metrics: MetricDefinition[];
  companies: ReturnType<typeof byCompany>;
  showDefinitions: boolean;
  onPick(code: string, year: number, metric: string): void;
}

const control = "mt-1 h-9 w-full min-w-0 rounded-md border border-border-strong bg-surface-2 px-2 text-base text-fg placeholder:text-fg-2 hover:border-fg-4 focus-visible:outline-2 focus-visible:outline-accent sm:text-sm";

function normalize(text: string) {
  return text.normalize("NFKC").trim().toLowerCase();
}

export function MetricPicker({ metrics, companies, showDefinitions, onPick }: Props) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [metricId, setMetricId] = useState("");
  const [reportKey, setReportKey] = useState("");
  const hint = useId();
  const search = normalize(query);
  const matches = metrics.filter(m =>
    [m.name, ...m.aliases].some(term => normalize(term).includes(search)),
  );
  const metric = matches.find(m => m.id === metricId);
  const reports = companies.flatMap(c => c.years.map(year => ({
    key: `${c.nature}:${c.stock_code}:${year}`, company: c, year,
  })));
  const report = reports.find(r => r.key === reportKey);

  return (
    <details className="mt-2" onToggle={e => setOpen(e.currentTarget.open)}>
      <summary className="w-fit cursor-pointer rounded-md py-1.5 text-[13px] font-medium text-accent hover:underline focus-visible:outline-2 focus-visible:outline-accent">
        按指标提问
        <span className="ml-2 text-xs text-fg-2 tabular-nums">{metrics.length} 项定义</span>
      </summary>
      <div className="grid items-end gap-3 pt-2 text-xs text-fg-2 sm:grid-cols-2 lg:grid-cols-[1fr_1.2fr_1.4fr_auto]">
        <label className="min-w-0">
          搜索名称或别名
          <input
            className={control}
            type="search"
            placeholder="例如，毛利率、ROA"
            value={query}
            onChange={e => {
              setQuery(e.currentTarget.value);
              setMetricId("");
            }}
          />
        </label>
        <label className="min-w-0">
          登记指标
          <select
            className={control}
            value={metricId}
            disabled={!matches.length}
            onChange={e => setMetricId(e.currentTarget.value)}
          >
            <option value="">请选择指标</option>
            {matches.map(m => <option key={m.id} value={m.id}>{m.name}</option>)}
          </select>
        </label>
        <label className="min-w-0">
          公司与年度
          <select
            className={control + " tabular-nums"}
            value={reportKey}
            onChange={e => setReportKey(e.currentTarget.value)}
          >
            <option value="">请选择公司与年度</option>
            {(["real", "synthetic"] as const).map(nature => {
              const rows = reports.filter(r => r.company.nature === nature);
              return rows.length ? (
                <optgroup key={nature} label={nature === "real" ? "真实年报" : "合成样例"}>
                  {rows.map(({ key, company, year }) => (
                    <option key={key} value={key}>
                      {nature === "real" ? company.short_name : "合成样例"} {company.stock_code} · {year}
                    </option>
                  ))}
                </optgroup>
              ) : null;
            })}
          </select>
        </label>
        <Button
          type="button"
          disabled={!metric || !report}
          aria-describedby={hint}
          onClick={() => {
            if (metric && report) onPick(report.company.stock_code, report.year, metric.name);
          }}
        >
          填入问题
        </Button>
      </div>
      <p role="status" className="mt-2 text-xs leading-relaxed text-fg-2 tabular-nums wrap-anywhere">
        {report?.company.nature === "synthetic" && (
          <Chip tone="warn" className="mr-2 border-dashed">合成样例 · 虚构数据</Chip>
        )}
        {metric
          ? `${metric.name} · 版本 ${metric.version}${metric.aliases.length ? " · 别名 " + metric.aliases.join("、") : ""}`
          : matches.length ? `找到 ${matches.length} 项定义` : "未找到指标，请更换关键词。"}
      </p>
      <p id={hint} className="mt-1 text-xs leading-relaxed text-fg-2">
        能否计算取决于已核验的年报字段。填入会替换原文，点击「核一遍」后才提交。
      </p>
      {open && showDefinitions && metric && (
        <MetricExplanation key={`${metric.id}:${metric.version}`} metric={metric} />
      )}
    </details>
  );
}
