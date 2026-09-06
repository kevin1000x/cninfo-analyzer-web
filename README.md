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
