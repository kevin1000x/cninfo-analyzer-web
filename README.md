# cninfo-analyzer-web

Web frontend for the [cninfo-financial-analyzer](https://github.com/kevin1000x/cninfo-financial-analyzer) Python pipeline. Lets users submit a stock-code/year batch, watch the streaming-analysis log, and download the resulting xlsx — all without touching the CLI.

> **Note:** Result rows may be fewer than submitted tasks when CNINFO has no matching announcement for a stock/year/type combination, or a report fails to download or parse. This is pipeline-layer behavior, not a web-layer bug.

## Stack

- **Vite 8** + React 19 + TypeScript 6
- **Tailwind CSS v4** (no PostCSS step, via `@tailwindcss/vite`)
- **EventSource** native API for streaming (no third-party SSE lib needed because the backend is reached through a same-origin proxy)
- **Cloudflare Pages Functions** (`functions/api/proxy/[[path]].ts`) for the same-origin proxy in production
- **Vite `server.proxy`** for the same proxy in local dev

There is intentionally no state management library, no custom routing, and no UI framework beyond Tailwind. Adding shadcn/ui later is `npx shadcn@latest init` away.

UI design decisions — tokens, typography, motion, states — live in [DESIGN.md](./DESIGN.md); read it before changing the interface.

## Local development

The frontend talks to a locally-running FastAPI backend through Vite's dev-server proxy. Start both:

```bash
# Terminal 1 — backend
cd /path/to/cninfo-financial-analyzer
export CNINFO_COOKIES_FILE=/path/to/cookies.json   # JSON jar from a logged-in browser
uvicorn api.main:app --reload --port 8000

# Terminal 2 — frontend
cd /path/to/cninfo-analyzer-web
npm run dev
# open http://localhost:5173
```

The backend should run **without** `API_TOKEN` locally; the dev proxy doesn't inject Authorization. Any request the browser makes to `/api/proxy/*` is rewritten by Vite to `http://localhost:8000/*` and the response (including SSE) streams straight back.

## Production deployment

`functions/api/proxy/[[path]].ts` is a Cloudflare Pages Function that takes the same `/api/proxy/*` URL and:

1. Forwards to a named Cloudflare Tunnel that points at the FastAPI backend
2. Injects `Authorization: Bearer <API_TOKEN>` from a Pages secret
3. Streams `/jobs/{id}/stream` responses with `ReadableStream` pass-through

Two Pages secrets to set before `wrangler pages deploy`:

```bash
npx wrangler pages secret put API_BASE   # https://cninfo-api.your-domain.com
npx wrangler pages secret put API_TOKEN  # same value uvicorn was started with
```

`API_BASE` must be a **named** tunnel; quick tunnels (`*.trycloudflare.com`) don't support SSE.

## 结论核查（`#/audit`）

第二个视图，接的是 **另一个后端**：finaudit 的核查服务。

把一段财报分析结论粘进来（券商 AI、问财、雪球、任何 LLM 的输出），系统把它拆成
可核声明**逐条判定**，每条附一条可独立复核的证据链。
系统会在第一行说明如何理解输入。代码与年份不算待核数值。

1. 在覆盖清单点选公司与年报年份，可填入单项问题。合成样例默认折叠，使用虚构公司与数值。
2. 选择「口径对照」或「五态示例」，点击「核一遍」或按 Ctrl / ⌘ + Enter。只输入公开信息。服务配置模型后可能会向模型发送问题。
3. 在「五态示例」中筛选「不一致」，仍会显示原来的第 3 条。展开「查看证据」，点击「复制第 3 条证据」即可单独复制这条证据原文。若服务尚未返回逐条证据，仍可查看下方完整报告。
4. 超过 24 条的报告可在浏览器内跨页查找声明原文，忽略空白、全半角和英文字母大小写。关键词与判定筛选同时生效，判定数量随查找结果更新。按 Esc 清除关键词，保留判定筛选。每页最多 24 条，切换筛选回第一页，序号始终对应完整报告。「复制完整报告」和「下载完整报告」均包含所有页和所有判定。若浏览器拒绝自动复制，可手动复制页面选中的原文。编辑、清空或切换样例会取消未完成的核查请求并移除旧结果。
5. 若证据附有真实年报的完整指纹，可展开「核对年报 PDF 指纹」。贵州茅台 2023 年报、万华化学 2019 年报在公司代码、年度和完整 SHA-256 均匹配时，提供「在巨潮查看原件」。点击原件或证据页码才会在新标签页打开预设的巨潮 PDF 地址，不预取文件，不发送来源页。部分阅读器不支持自动跳页，可手动输入页码。
6. 从巨潮资讯网下载对应年报后，运行 `sha256sum 年报.pdf`，将输出开头的 64 位指纹粘贴到对应公司与年度下。页面仅在本地比较指纹，不读取文件、不上传或保存输入。即使文件指纹相同，财务结论仍需单独核查。
7. 确认原文可公开后再点「生成复算链接」。任何拿到链接的人都能读到原文。接收方打开链接只会填入草稿，确认内容后需主动核查。复算采用接收方当前的指标、数据和模型配置，结果可能变化。

点击「下载完整报告」时，页面请求浏览器将服务返回的报告原文保存为 UTF-8 纯文本 `finaudit-report.txt`。下载在本地完成，无需再次请求服务。文件仅包含「核查报告与证据链」下的原文。页面另列的模型服务提示不会写入文件。原文可能包含输入和证据，请妥善保管。

链接把输入和 UTF-8 字节数放在 `#/audit?text=…&bytes=…` 中。长度只用于发现截断，无法验证来源。页面读取后会清除地址栏中的原文，刷新、后退或前进也不会恢复这份草稿。剪贴板、浏览器或聊天客户端仍可能保留原文。链接不授予工作台访问权限。

证据页码来自每条回答的取数依据（`provenance`）和标记依据（`flag_inputs`）。仅当页码在该 PDF 范围内且该条证据原文也列出这一页时，才提供跳页链接。页码按整份报告分文件去重排序，不随判定筛选变化。旧版服务缺少页码时仍可核对文件指纹。

「少数股东权益占比」涉及的合并范围附注可能跨页。证据标明章节起点且触发合并范围变动标记时，另列「其他原因的合并范围变动」的续页导航。茅台 2023 年见第 121 页，万华 2019 年见第 173 页。

服务在覆盖清单中提供有效的 `metrics` 目录时，可展开「按指标提问」，用名称或别名（如 ROA）筛选定义。选择指标、公司与年度，点击「填入问题」后再核查。选择过程仅在浏览器内进行。目录列出已登记的定义，实际能否计算取决于相应年报的已核验字段。

独立服务声明 `metric_details: true` 时，选中指标后可点「查看指标口径」。只向 `GET /coverage?metric=<id>` 发送登记标识。正文、拒答条件、注意事项和表达式附录均来自同一份指标定义。页面核对名称、标识、别名、版本和全文的 UTF-8 SHA-256，随后可复制原文。摘要随响应返回，用于检查内容是否完整，不能验证服务器身份。收起、搜索或换指标会终止旧请求。旧版服务仍可选指标提问。

覆盖清单和核查请求各有 30 秒等待时间，含读取响应正文。核查请求的时限也包含浏览器核对提问指纹的时间。超时后可以手动重试。
核查时向 `POST /verify` 发送 `Accept: application/x-ndjson`。独立服务支持逐行返回输入校验和证据生成进度。页面只在流正常结束、末行完整且仅有一份报告时交付结果。旧版服务仍可在同一次请求中返回 JSON。两种格式均要求 HTTP 200。中断、超时或切换输入不会自动重发。
客户端按实际读取的解压后字节数限制响应。核查报告最多 16 MiB，进度最多 32 条且每条不超过 512 字节。清单、单项口径和单项问答各限 1 MiB。
若服务给出数值判定却同时拒答，或缺少计算值、数据来源或格式有效的执行哈希，页面会提示报告不完整。浏览器按服务端空白规则比对提交内容和回显原文。复制带来的 BOM 按等字节长度空格发送，本地草稿保留。提问和逐条证据均对照附录中的提问指纹与执行指纹。
浏览器还会用 Web Crypto 对每条实际提问合并空白后重算 UTF-8 SHA-256，包括从前文补入的主体、期间等内容。单项提问的指纹不符或无法核对时，页面不展示该答复。逐条核查时，若指纹无法确认、证据与原序号或完整报告不符，页面保留完整报告，停用单条证据。旧服务没有逐条证据时仍可看完整报告。每次最多重算 24 个已回答条目的指纹，每个合并空白后的题面最多 32 KiB。此检查不能认证服务来源，浏览器也不独立复算执行指纹。

⚠️ URL 仍是 `#/audit`（那个链接已经在流通），改的是标签与内容，不是地址。它和批量分析链路不共用任何东西 ——
不同的路由、不同的 Pages secret、不同的形态：

| | `/api/proxy/*` | `/api/audit/*` |
|---|---|---|
| 后端 | cninfo FastAPI | finaudit 问答服务 |
| 形态 | 有状态任务，单任务，并发 429，SSE 流 | **无状态请求–响应**，核查可选 NDJSON 进度 |
| 用途 | 提交一批年报，看日志，下 xlsx | 粘一段结论，逐条判定 + 每条一条可复核的证据链 |

设计意图与**五条**硬约束（覆盖面先于输入框、真实/合成必须分得开、正文逐字来自服务端、
第一行印「我把这段话读成什么」、**「核不了」不许漆成红叉**）
写在 `DESIGN.md` 的「第二个视图」一节。

### 本地开发

```bash
# 终端 1 —— finaudit 问答服务（无状态，零 Web 框架依赖）
cd /path/to/finaudit-agent
PYTHONPATH=src python -m service.api      # 监听 8100

# 终端 2 —— 前端
npm run dev                                # http://localhost:5173/#/audit
```

`vite.config.ts` 把 `/api/audit/*` 转发到 `http://localhost:8100`。
问答服务绑回环地址时不需要令牌；**绑非回环地址且没设令牌会拒绝启动**（有意如此：
「设了才检查」会让「部署时忘了配」变成一个完全敞开、且没有任何一处会响的服务）。

### 生产部署：多两个 Pages secret

```bash
npx wrangler pages secret put AUDIT_API_BASE        # 问答服务的 origin，不带尾斜杠
npx wrangler pages secret put AUDIT_API_TOKEN       # = 服务端的 FINAUDIT_API_TOKEN
npx wrangler pages secret put AUDIT_PLATFORM_TOKEN  # 可选：托管平台自己的门禁令牌
```

`AUDIT_API_TOKEN` 与服务端的 `FINAUDIT_API_TOKEN` 必须是同一个值（两边名字不同）。

服务自己的令牌走 `X-Finaudit-Token`，平台令牌走 `Authorization`。
未配 `AUDIT_PLATFORM_TOKEN` 时，两个请求头均使用服务令牌。

`functions/api/audit/[[path]].ts` 只放行 `GET /coverage`、`POST /answer` 与 `POST /verify`。
POST 需要 `application/json`。代理先限制字节数，再将固定长度的请求体转发到服务。
代理不跟随重定向，响应禁止缓存。核查服务缺少必需配置时，覆盖清单提示重试，批量分析视图不受影响。

### 本机联调

在本仓执行 `npm ci`。在同一 Python 环境安装配套仓的依赖和 Playwright，并安装 Chromium。
下例假设两个仓的目录同级，且 5173、8100 端口空闲。配套仓需支持逐条证据、年报 PDF 完整指纹及覆盖清单中的指标目录。

```sh
python -m pip install -e ../finaudit-agent playwright
python -m playwright install chromium
python tests/browser/audit.py ../finaudit-agent
```

可设置 `CHROMIUM` 指向现有浏览器。脚本会启动并关闭本机 Vite 和核查服务，强制关闭模型。
它在 1360 px 浅色和 375 px 深色页面验证指标筛选、旧版服务兼容、证据索引、原件与证据页链接、文件指纹比对、键盘输入、单条与整份复制、剪贴板权限受限时的手动复制、复算链接、历史导航、流式进度、切换、超限、失败重试与取消。
浏览器只检查链接地址与属性，不打开外站。脚本会拦截非本机来源的请求，并要求此类请求数为零。
使用 `AUDIT_SCREENSHOTS` 指定截图目录。该脚本使用 Vite 的开发代理，Pages 函数另由 `npm test` 以模拟上游测试。

## Layout

```
src/
├── lib/
│   ├── api.ts          # fetch wrappers around /api/proxy/...
│   ├── jobStore.ts     # localStorage for the active job id
│   ├── types.ts        # mirrors backend SSE payload shapes
│   └── utils.ts        # cn() helper
├── components/
│   ├── JobForm.tsx     # stock codes / years / report type / TNI toggle
│   ├── StreamView.tsx  # EventSource consumer + log rendering
│   └── ResultCard.tsx  # done state + xlsx download
├── App.tsx             # boot, refresh-recovery, view orchestration
├── main.tsx
├── index.css           # Tailwind v4 entry
functions/api/proxy/
└── [[path]].ts         # Cloudflare Pages Function (prod-only)
```

## Refresh recovery

The active `job_id` is mirrored to `localStorage`. On page load the app calls `GET /api/proxy/jobs/{id}` first; if the backend still knows about it, the SSE stream is reattached and the user sees the full history (capped at 1000 events on the backend) replayed as if they never left.

If the backend has restarted (in-memory job state is lost), the stale id is silently dropped and the form is shown.

## TNI financial-data choices

- **自动获取 AKShare 财务数据**（默认）：后端获取年度 ROA，且在配置 Supabase 后缓存指标；浏览器不会访问 Supabase。
- **使用 examples/financial_data.csv**：用于可复现的演示数据。
- **不计算 TNI**：仅运行情感与可读性分析。

## What's intentionally not implemented (yet)

- **Custom financial-data upload** — AKShare 与示例 CSV 已支持，用户上传仍需独立的格式校验与访问控制
- **Multiple concurrent jobs** — backend is single-job by design (returns 429); UI matches
- **Auth UI** — token lives in the Pages Function, the browser never sees it
- **Charts** — once the xlsx workflow is solid, add an inline `tone_normalized` × year scatter
- **shadcn/ui polish** — manual Tailwind for v0; promote to shadcn when component reuse warrants it
