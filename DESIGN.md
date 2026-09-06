# DESIGN.md — cninfo-analyzer-web 设计规范

本文件是前端界面的设计事实来源（source of truth）。改 UI 前先读这里；改了设计，先改这里。
后续会话可用 `interface-design` skill 依此执行；审查用 `web-design-guidelines` skill。

## 意图（Intent）

- **使用者**：做中国上市公司年报文本研究的分析师/研究生。打开这个页面是为了提交一批「股票代码 × 年份」的分析任务，可信地看到流水线进度，然后拿走 xlsx。一天会来多次。
- **核心动词**：提交 → 盯进度 → 下载结果。页面的一切层级为这条路径服务。
- **气质**：冷静、精确、高密度的**研究工作台**，像金融终端，不像营销页。拒绝蓝紫渐变、巨型 Hero、低信息密度的演示感。

## 领域（Domain）

巨潮公告 · 年报 PDF · MD&A 节选 · jieba 分词 · 情感测度（Tone）· Fog 可读性指数 · TNI 创新度 · 观测值（rows）· z-score 标准化 · SSE 流水线事件。

**色彩世界**：报告纸面白、打印油墨黑、行情屏墨绿、Excel 表头绿、公告红章、石墨灰、终端屏暗底。
**签名元素（Signature）**：「任务进度轨」——忠实于流式引擎的三段节奏（接收任务 → 逐份处理 k/N → 汇总导出），配当前任务指示条与终端式日志面板；等宽数字（tabular-nums）贯穿全部动态数值。
（注意：后端 web 路径 `run_streaming` 不输出批量路径的 `PHASE n:` 日志，进度轨必须依据 `[k/N]` 任务行与导出标记推导，不得照搬批量阶段。）

## 拒绝的默认（Rejected defaults)

1. 蓝紫渐变 / 装饰性大色块 → 纸面中性色 + 单一墨绿强调（60/30/10）。
2. 英文枚举值直接当文案（`annual` / `semi_annual`）→ 中文标签为主，mono 值作辅助。
3. 裸 `<pre>` 日志流 → 终端面板 + 级别配色 + 阶段轨。
4. 大圆角 + 重阴影的卡片堆叠 → 细边框 + 极轻阴影的工作台密度。

## Tokens

Tailwind v4 `@theme inline` 定义在 `src/index.css`，语义色随 `prefers-color-scheme` 翻转：

| Token | Light | Dark | 用途 |
| --- | --- | --- | --- |
| `canvas` | `#fafafa` | `#09090b` | 页面底 |
| `surface` | `#ffffff` | `#111113` | 卡片/面板 |
| `surface-2` | `#f4f4f5` | `#1b1b1f` | 输入/嵌入面（比表面略深 = 「可输入」） |
| `fg` / `fg-2` / `fg-3` / `fg-4` | zinc 950/600/500/400 | zinc 50/400/500/600 | 文本四级层次 |
| `border` | `rgba(0,0,0,.08)` | `rgba(255,255,255,.08)` | 发丝分隔 |
| `border-strong` | `rgba(0,0,0,.16)` | `rgba(255,255,255,.16)` | 控件描边 |
| `accent` | `#047857`（emerald-700 墨绿） | `#34d399`（emerald-400） | 主操作/进行中/品牌 |
| `accent-soft` | `#ecfdf5` | `rgba(16,185,129,.10)` | 强调底色 |
| `danger` / `warn` | red-600 / amber-600 | red-400 / amber-400 | 语义色，仅表意不装饰 |

- 深度策略：**细边框为主**，light 模式卡片加一层极轻阴影；dark 模式只靠边框分层。不混用。
- 圆角刻度：控件 6px（`rounded-md`）· 卡片 10px（`rounded-[10px]`）· 终端/大容器 12px。
- 间距基数 4px；面板内边距 16px，组间 12px，区块间 24–32px。

## 排版

- 字体：`Inter Variable`（拉丁/数字）+ 系统 CJK 栈（苹方/雅黑）；代码、股票代码、日志、计时用 `JetBrains Mono Variable`。
- 字阶（≈1.25，基准 14）：`11 caption · 12 meta · 14 body · 16 h3 · 20 h2 · 28 h1`。
- 层级靠**字重 + 颜色**，不只靠字号：600 主值 / 500 标签 / 400 辅助，配合 fg 四级。
- 全部动态数字（计数、计时、rows）加 `tabular-nums`；标题 `text-balance`，正文 `text-pretty`。

## 动效

- 只动 `transform` / `opacity`，绝不 `transition: all`；时长 120–200ms。
- 缓动统一 `cubic-bezier(0.23, 1, 0.32, 1)`（ease-out 族），入场不用 ease-in；按压 `scale(.97)`。
- 新日志行：120ms 淡入 + 4px 上移；状态点运行中呼吸；全部尊重 `prefers-reduced-motion`。
- 高频操作（取消、重置）不加动画延迟。

## 状态清单（缺一个都不算完成）

- 交互件：default / hover / active / focus-visible / disabled。
- 数据区：连接中（replay 提示）/ 运行中 / 已完成 / 失败 / 已取消 / 空态。
- 表单：行内校验错误 + 提交中 loading；提交按钮在请求发出前保持可用。

## 工具链与研究来源

- 设计/动效 skills：`interface-design`、`emil-design-eng`、`animate` / `review-animations`、`web-design-guidelines`、`react-best-practices`（`~/.agents/skills/`）。
- 审查门：提交 UI 变更前过一遍 Vercel Web Interface Guidelines（`web-design-guidelines` skill 会拉取最新规则）。
- 真实产品参考：Linear / Vercel Dashboard / Mercury / Stripe Dashboard 的数据密度与导航模式；灵感库 Refero、Mobbin、SaaSFrame、Godly（网页检索即可）。
- 组件搜索：21st.dev MCP、shadcn/ui、Magic UI、React Bits —— 需要 MCP/API key，暂未接入；接入后在提交前先搜成熟组件再手写。
