"""Optional end-to-end check against a local finaudit-agent checkout, with models off."""

import argparse
import json
import os
from pathlib import Path
import socket
import subprocess
import sys
import time
from contextlib import contextmanager

from playwright.sync_api import expect, sync_playwright


ROOT = Path(__file__).resolve().parents[2]
ORIGIN = "http://127.0.0.1:5173"
WANHUA = "https://static.cninfo.com.cn/finalpage/2020-03-31/1207432775.PDF"
MOUTAI = "https://static.cninfo.com.cn/finalpage/2024-04-03/1219506510.PDF"


@contextmanager
def local_service(command, cwd, port):
    # Do not test against, or terminate, a service the developer already has open.
    with socket.socket() as sock:
        if os.name == "posix":
            # Match HTTPServer and Vite on immediate reruns after TIME_WAIT.
            sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        sock.bind(("127.0.0.1", port))
    env = dict(os.environ, FINAUDIT_API_TOKEN="", FINAUDIT_MODEL_KEY="")
    with subprocess.Popen(command, cwd=cwd, env=env) as process:
        try:
            for _ in range(150):
                if process.poll() is not None:
                    raise RuntimeError(f"Service on port {port} exited during startup")
                try:
                    with socket.create_connection(("127.0.0.1", port), timeout=0.3):
                        break
                except OSError:
                    time.sleep(0.1)
            else:
                raise TimeoutError(f"Local server on port {port} did not start")
            yield
        finally:
            process.terminate()


@contextmanager
def deny_copy_on_exit(page):
    """Hold a clipboard write until the caller has finished interacting."""
    deny = page.evaluate_handle("""() => {
        let rejectWrite;
        navigator.clipboard.writeText = () => new Promise((_, reject) => { rejectWrite = reject; });
        return () => rejectWrite(new DOMException("Permission denied", "NotAllowedError"));
    }""")
    try:
        yield
        deny.evaluate("reject => reject()")
    finally:
        page.evaluate("delete navigator.clipboard.writeText")
        deny.dispose()


def assert_contrast(locator, pseudo=None):
    """Check small text against the actual input or claim row background."""
    ratio = locator.evaluate(r"""(el, pseudo) => {
        const luminance = rgb => {
            const [r, g, b] = rgb.match(/\d+/g).map(n => {
                const v = Number(n) / 255;
                return v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4;
            });
            return .2126 * r + .7152 * g + .0722 * b;
        };
        const fg = luminance(getComputedStyle(el, pseudo).color);
        const bg = luminance(getComputedStyle(el.closest('textarea,li')).backgroundColor);
        return (Math.max(fg, bg) + .05) / (Math.min(fg, bg) + .05);
    }""", pseudo)
    assert ratio >= 4.5, (locator, ratio)


def assert_pdf_links(report, pdf, pages):
    """Inspect anchors only. Neither open a new tab nor download a PDF."""
    links = report.locator("details a")
    expected = [pdf] + [f"{pdf}#page={number}" for number in pages]
    expect(links).to_have_count(len(expected))
    expect(links.first).to_contain_text("在巨潮查看原件")
    for index, href in enumerate(expected):
        link = links.nth(index)
        expect(link).to_be_visible()
        expect(link).to_have_attribute("href", href)
        expect(link).to_have_attribute("target", "_blank")
        expect(link).to_have_attribute("rel", "noopener noreferrer")
        expect(link).to_have_attribute("referrerpolicy", "no-referrer")
        assert link.evaluate("a => a.getBoundingClientRect().right <= innerWidth")


def capture_next_response(page, pattern):
    # Chromium can discard streamed bodies from its network inspector. Tee
    # the next matching response without resubmitting it.
    page.evaluate("""pattern => {
        delete window.capturedBody
        const original = window.fetch
        window.fetch = async (...args) => {
            const response = await original(...args)
            if (response.url.includes(pattern)) {
                window.fetch = original
                window.capturedBody = response.clone().text()
            }
            return response
        }
    }""", pattern)


def check_metric_details(page, picker, search, metrics, button, capture, requests):
    """A definition is fetched explicitly. It must never replace a live report."""
    detail = "**/api/audit/coverage?metric=*"
    load = button("查看指标口径")
    close = button("收起指标口径")
    original = page.get_by_label("指标口径原文")
    copy = button("复制指标口径")
    full = page.get_by_label("完整核查报告原文")
    prior = full.text_content()
    assert not requests
    expect(load).to_be_visible(timeout=1800)
    capture_next_response(page, '/api/audit/coverage?metric=')
    with page.expect_response(detail) as response:
        load.press("Enter")
    assert response.value.status == 200
    page.wait_for_function("window.capturedBody !== undefined")
    definition = json.loads(page.evaluate("window.capturedBody"))
    expected = definition["page"]
    assert requests == [("GET", ORIGIN + "/api/audit/coverage?metric=" + metrics.input_value())]
    expect(original).to_be_visible()
    assert original.text_content() == expected
    assert "总资产收益率" in expected and "系统实际执行的表达式" in expected
    expect(close).to_have_attribute("aria-expanded", "true")
    original.scroll_into_view_if_needed()
    capture("metric-detail")
    copy.press("Enter")
    page.wait_for_function("async t => (await navigator.clipboard.readText()) === t", arg=expected)
    with deny_copy_on_exit(page):
        copy.click()
    expect(original).to_be_focused()
    assert page.evaluate("window.getSelection().getRangeAt(0).toString()") == expected
    original.press("Escape")
    expect(load).to_be_focused()
    expect(original).not_to_be_attached()

    # A temporary error is recoverable without editing the question.
    page.route(detail, lambda route: route.fulfill(status=503, json={"detail": "暂不可用"}), times=1)
    load.click()
    expect(button("重新读取口径")).to_be_visible()
    expect(original).not_to_be_attached()
    # Keep the real version and digest, but split off the last lines.
    page.route(detail, lambda route: route.fulfill(
        json={**definition, "page": expected[:-20]}
    ), times=1)
    button("重新读取口径").click()
    expect(page.get_by_text("未取得与所选指标及版本对应的完整口径。")).to_be_visible()
    expect(original).not_to_be_attached()
    expect(copy).not_to_be_attached()
    button("重新读取口径").click()
    expect(original).to_be_visible()
    assert original.text_content() == expected
    picker.press("Enter")
    expect(original).not_to_be_attached()
    picker.press("Enter")
    expect(load).to_have_attribute("aria-expanded", "false")
    assert len(requests) == 4

    # Hold one read open at a time and observe the real fetch AbortSignal.
    search.fill("")
    metrics.select_option(label="总资产收益率")
    for change in ("switch", "search", "close", "collapse"):
        page.evaluate("""() => {
            const original = window.fetch
            window.fetch = (...args) => {
                if (String(args[0]).includes('/coverage?metric=')) {
                    window.fetch = original
                    window.metricSignal = args[1].signal
                }
                return original(...args)
            }
        }""")
        pending = []
        page.route(detail, lambda route: pending.append(route), times=1)
        with page.expect_request(detail):
            load.press("Enter")
        expect(page.get_by_text("正在读取指标口径…")).to_be_visible()
        assert not page.evaluate("window.metricSignal.aborted")
        if change == "switch":
            metrics.select_option(label="毛利率")
        elif change == "search":
            search.fill("毛利率")
            expect(load).not_to_be_attached()
            metrics.select_option(label="毛利率")
        elif change == "close":
            close.press("Enter")
        else:
            picker.press("Enter")
        page.wait_for_function("window.metricSignal.aborted")
        pending[0].abort()
        if change == "collapse":
            picker.press("Enter")
        expect(load).to_have_attribute("aria-expanded", "false")
        expect(original).not_to_be_attached()
    assert len(requests) == 8
    assert full.text_content() == prior
    search.fill("ｒｏａ")
    metrics.select_option(label="总资产收益率")


def check_question_hashes(page, edit, report, button, endpoint, example):
    """A stale hash can agree everywhere in the response and still not match the question."""
    def with_old_hash(data, answer):
        digest = answer["question_sha256"]
        assert digest in data["page"] and digest != "0" * 64
        return json.loads(json.dumps(data).replace(digest, "0" * 64))

    # A malformed claim appendix must not make any other isolated appendix look verified.
    stale = with_old_hash(example, example["report"]["claims"][0]["answer"])
    page.route(endpoint, lambda route: route.fulfill(json=stale), times=1)
    button("五态示例").click()
    button("核一遍").click()
    report.wait_for()
    expect(report.locator("li summary")).to_have_count(0)
    assert report.locator("pre").last.text_content() == stale["page"]
    expect(report).to_contain_text("无法核对这条声明的证据")

    edit.fill("贵州茅台 2023 年毛利率是多少？")
    capture_next_response(page, "/api/audit/verify")
    button("核一遍").click()
    report.wait_for()
    question = json.loads(page.evaluate("window.capturedBody").splitlines()[-1])
    stale = with_old_hash(question, question["report"]["answer"])
    page.route(endpoint, lambda route: route.fulfill(json=stale), times=1)
    button("核一遍").click()
    button("重新核查").wait_for()
    expect(report).not_to_be_attached()

    # Old digest resolution after editing cannot clear or replace a newer report.
    page.evaluate("""() => {
        const original = crypto.subtle.digest.bind(crypto.subtle)
        crypto.subtle.digest = (...args) => {
            crypto.subtle.digest = original
            return new Promise(resolve => {
                window.finishQuestion = () => resolve(original(...args))
            })
        }
    }""")
    button("重新核查").click()
    page.wait_for_function("() => !!window.finishQuestion", timeout=4000)
    expect(report).not_to_be_attached()
    edit.fill("600309 2019年（单位：百万元）\n600519 2023年营运资金176475，贵州茅台2023年毛利率91.96%")
    button("核一遍").click()
    report.wait_for()
    expect(report.locator("li summary")).to_have_count(2)
    page.evaluate("window.finishQuestion()")
    expect(report.locator("li summary")).to_have_count(2)
    expect(report).to_contain_text("未沿用")


def check(browser, width, theme):
    context = browser.new_context(
        viewport={"width": width, "height": 880}, color_scheme=theme, reduced_motion="reduce",
        device_scale_factor=2 if width == 1360 else 1, service_workers="block",
    )
    external = []

    def block_external(route):
        external.append(route.request.url)
        route.abort()

    context.route(lambda url: not url.startswith(ORIGIN + "/"), block_external)
    context.grant_permissions(["clipboard-read", "clipboard-write"], origin=ORIGIN)
    page = context.new_page()
    errors, posts = [], []
    page.on("pageerror", lambda error: errors.append(error))
    page.on("request", lambda req: posts.append(req.url) if req.method == "POST" else None)
    metric_requests = []
    page.on("request", lambda req: metric_requests.append((req.method, req.url))
            if "/coverage?metric=" in req.url else None)
    page.goto(ORIGIN + "/#/audit")
    edit = page.locator("textarea")
    report = page.get_by_role("article", name="核查报告")
    full = page.get_by_label("完整核查报告原文")
    fingerprints = report.locator("summary").filter(has_text="核对年报 PDF 指纹")

    def button(name):
        return page.get_by_role("button", name=name, exact=True)

    def download_report(expected):
        before = len(posts)
        target = button("下载完整报告")
        with page.expect_download(timeout=4000) as received:
            target.press("Enter")
        file = received.value
        assert file.suggested_filename == "finaudit-report.txt"
        assert file.path().read_bytes() == expected.encode("utf-8")
        assert len(posts) == before

    def capture(name):
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        if folder := os.environ.get("AUDIT_SCREENSHOTS"):
            Path(folder).mkdir(parents=True, exist_ok=True)
            page.screenshot(path=Path(folder) / f"{width}-{name}.png")

    edit.wait_for()
    page.evaluate("document.fonts.ready")
    assert_contrast(edit, "::placeholder")
    capture("input")
    page.locator('button[aria-label*="600309"]').first.click()
    assert "600309 2019" in edit.input_value() and "17.98" not in edit.input_value()
    edit.press("Control+Enter")
    report.wait_for()
    assert "0.5464" in full.text_content()
    expect(fingerprints).to_be_visible()
    fingerprints.press("Enter")
    assert_pdf_links(report, WANHUA, [6, 72])

    page.locator("section summary").filter(has_text="合成样例").first.click()
    page.locator('button[aria-label*="900001"]').first.click()
    edit.press("Control+Enter")
    report.wait_for()
    assert "合成样例" in report.locator("header").inner_text()
    expect(fingerprints).not_to_be_attached()
    expect(report.locator("a")).to_have_count(0)

    button("五态示例").click()
    expect(report).not_to_be_attached()
    capture_next_response(page, '/api/audit/verify')
    with page.expect_response("**/api/audit/verify") as api:
        button("核一遍").click()
    assert api.value.request.headers.get("accept") == "application/x-ndjson"
    assert api.value.headers["content-type"].split(";")[0] == "application/x-ndjson"
    page.wait_for_function("window.capturedBody !== undefined")
    first, second, result = map(json.loads, page.evaluate("window.capturedBody").splitlines())
    assert "输入已校验" in first["progress"]
    assert "正在生成证据页" in second["progress"]
    report.wait_for()
    assert result["page"] == full.text_content()
    assert report.locator("li").count() == 5
    assert report.locator("li summary").count() == 4
    capture("report")

    # The same PDF appears on several claims. Compare once, entirely locally.
    source = result["report"]["claims"][0]["answer"]["evidence"]
    digest = source["source_pdf_sha256"]
    local = report.locator("input")
    expect(local).to_have_count(1)
    expect(local).to_be_hidden()
    fingerprints.press("Enter")
    # The first page shortcut for each report comes from restatement evidence.
    pages = [5, 59, 60, 63, 64]
    assert_pdf_links(report, MOUTAI, pages)
    expect(local).to_have_accessible_name("600519 · 2023 年度报告 PDF 的 SHA-256")
    local.fill(digest.upper())
    match = report.get_by_text("文件指纹相同", exact=True)
    expect(match).to_be_visible()
    capture("fingerprint")
    local.fill(digest + "0")
    expect(local).to_have_attribute("aria-invalid", "true")
    expect(match).not_to_be_attached()
    local.fill(source["extraction_sha256"])
    expect(report.get_by_text("文件指纹不同", exact=False)).to_be_visible()
    expect(match).not_to_be_attached()
    assert full.text_content() == result["page"] and len(posts) == 3

    filters = page.get_by_role("group", name="按判定筛选")
    filters.get_by_role("button", name="不一致").click()
    assert report.locator("li").count() == 1
    assert_pdf_links(report, MOUTAI, pages)
    fingerprints.press("Enter")
    assert_contrast(report.locator("li").get_by_text("3.", exact=True))
    summary = report.locator("li[value='3'] summary")
    evidence = report.locator("li pre")
    copy_claim = button("复制第 3 条证据")
    expect(copy_claim).to_be_hidden()
    summary.press("Enter")
    snippet = evidence.text_content()
    assert snippet == result["evidence"][2] and "4.623892" in snippet
    capture("evidence")
    copy_claim.press("Enter")
    page.wait_for_function("async text => (await navigator.clipboard.readText()) === text", arg=snippet)

    # A late rejection must not move focus or select hidden evidence.
    with deny_copy_on_exit(page):
        copy_claim.click()
        summary.press("Enter")
        expect(evidence).to_be_hidden()
    expect(summary).to_be_focused()
    assert page.evaluate("window.getSelection().isCollapsed")

    summary.press("Enter")
    manual = report.get_by_text("无法自动复制，请手动复制选中的原文。", exact=True)
    with deny_copy_on_exit(page):
        copy_claim.click()
    expect(evidence).to_be_focused()
    assert page.evaluate("window.getSelection().getRangeAt(0).toString()") == snippet
    expect(manual).to_be_visible()
    page.evaluate("window.getSelection().collapseToStart()")
    expect(manual).not_to_be_attached(timeout=1000)

    # Moving to a second copy target must retire the first manual-copy hint.
    with deny_copy_on_exit(page):
        copy_claim.click()
    expect(evidence).to_be_focused()
    expect(manual).to_be_visible()
    with deny_copy_on_exit(page):
        button("复制完整报告").click()
    expect(full).to_be_focused()
    assert page.evaluate("window.getSelection().getRangeAt(0).toString()") == result["page"]
    expect(manual).to_have_count(1, timeout=1000)
    expect(report.locator("header").get_by_text("无法自动复制", exact=False)).to_be_visible()

    button("复制完整报告").click()
    page.wait_for_function("""async () => (await navigator.clipboard.readText()) ===
        document.querySelector('pre[aria-label=完整核查报告原文]').textContent""")
    assert len(posts) == 3 and full.text_content() == result["page"]
    # Failure to create a local Blob URL must leave the original report accessible.
    page.evaluate("window.savedBlobURL = URL.createObjectURL; URL.createObjectURL = undefined")
    button("下载完整报告").click()
    warning = report.get_by_text("无法启动下载，请复制完整报告。", exact=True)
    expect(warning).to_be_visible()
    expect(button("复制完整报告")).to_be_enabled()
    capture("download-fallback")
    page.evaluate("URL.createObjectURL = window.savedBlobURL; delete window.savedBlobURL")
    download_report(result["page"])
    expect(warning).not_to_be_attached()
    with deny_copy_on_exit(page):
        copy_claim.click()
        button("清空").click()
    expect(edit).to_be_focused()
    assert not edit.input_value() and not report.count()

    edit.fill("财" * 3000)
    button("核一遍").click()
    assert len(posts) == 3 and len(edit.input_value()) == 3000
    button("口径对照").click()
    button("核一遍").click()
    report.wait_for()
    assert report.locator("li").count() == 2
    expect(local).to_have_value("")
    expect(local).to_be_hidden()
    capture("margin")
    if folder := os.environ.get("AUDIT_SCREENSHOTS"):
        filters.locator("..").screenshot(path=Path(folder) / f"{width}-margin-claims.png")
    edit.fill("900001 2023 年毛利率 50.6%")
    button("核一遍").click()
    report.wait_for()
    assert "合成样例" in report.locator("li").inner_text()

    # Search and selection stay local. Only an explicit click replaces the draft.
    picker = page.locator("summary").filter(has_text="按指标提问")
    picker.press("Enter")
    search = page.get_by_role("searchbox", name="搜索名称或别名")
    metrics = page.get_by_role("combobox", name="登记指标")
    companies = page.get_by_role("combobox", name="公司与年度")
    before = len(posts)
    search.fill("未知指标")
    expect(metrics).to_be_disabled()
    expect(button("填入问题")).to_be_disabled()
    search.fill(" ｒｏａ ")
    metrics.select_option(label="总资产收益率")
    companies.select_option("synthetic:900001:2023")
    expect(page.get_by_text("合成样例 · 虚构数据", exact=True)).to_be_visible()
    companies.select_option("real:600519:2023")
    check_metric_details(page, picker, search, metrics, button, capture, metric_requests)
    expect(edit).to_have_value("900001 2023 年毛利率 50.6%")
    expect(report).to_be_visible()
    capture("catalog")
    button("填入问题").press("Enter")
    expect(edit).to_have_value("600519 2023 年的总资产收益率是多少？")
    expect(edit).to_be_focused()
    expect(report).not_to_be_attached()
    assert len(posts) == before
    search.fill("毛利率")
    expect(button("填入问题")).to_be_disabled()
    metrics.select_option(label="毛利率")
    button("填入问题").click()
    assert len(posts) == before
    edit.press("Control+Enter")
    report.wait_for()
    assert "0.919649" in full.text_content()
    picker.press("Enter")

    # A scope-change reference starts a section. The checked box is on a later page.
    for code, year, pdf, pages in [
        ("600519", 2023, MOUTAI, [61, 120, 121]),
        ("600309", 2019, WANHUA, [73, 169, 173]),
    ]:
        edit.fill(f"\ufeff\n{code} {year} 年少数股东权益占比是多少？")
        edit.press("Control+Enter")
        report.wait_for()
        fingerprints.press("Enter")
        assert_pdf_links(report, pdf, pages)
        expect(report.get_by_text("其他原因的合并范围变动", exact=False).first).to_be_visible()
        capture("scope-" + code)

    # A replay link is a text draft. Never submit it on load or send the
    # fragment over the network, including after same-tab navigation.
    draft = "贵州茅台 2023 年毛利率 91.96%。\n复核 + & <b>测试</b> #"
    edit.fill(draft)
    edit.press("Control+Enter")
    report.wait_for()
    original = full.text_content()
    before = len(posts)
    generate = button("生成复算链接")
    expect(generate).to_have_count(1, timeout=3500)
    generate.press("Enter")
    link = report.get_by_label("复算链接原文")
    expect(link).to_be_visible()
    href = link.text_content()
    assert href.startswith(ORIGIN + "/#/audit?text=") and "&bytes=" in href
    assert len(posts) == before
    button("复制复算链接").click()
    page.wait_for_function("async url => (await navigator.clipboard.readText()) === url", arg=href)
    capture("share")

    opened = context.new_page()
    requests = []
    opened.on("request", lambda req: requests.append((req.method, req.url)))
    opened.goto(href)
    other = opened.locator("textarea")
    expect(other).to_have_value(draft)
    expect(opened.get_by_text("已从链接填入原文", exact=False)).to_be_visible()
    assert opened.url == ORIGIN + "/#/audit"
    assert not opened.locator("article").count() and not opened.locator("form b").count()
    assert all(method == "GET" and "text=" not in url for method, url in requests)
    other.press("Control+Enter")
    expect(opened.get_by_label("完整核查报告原文")).to_have_text(original, use_inner_text=False)
    assert opened.get_by_label("完整核查报告原文").text_content() == original
    assert len([r for r in requests if r[0] == "POST"]) == 1
    opened.close()

    page.goto(href[:-1])
    expect(page.get_by_text("复算链接不完整", exact=False)).to_be_visible()
    expect(edit).to_have_value("")
    expect(report).not_to_be_attached()
    page.goto(href)
    expect(edit).to_have_value(draft)
    assert len(posts) == before
    edit.fill("新的草稿")
    expect(page.get_by_text("已从链接填入原文", exact=False)).not_to_be_attached()
    page.goto(href)
    expect(edit).to_have_value(draft)
    assert len(posts) == before

    # Scrubbed links share the same URL. Back/forward still retire the draft
    # even if the browser has no hashchange event to dispatch.
    page.evaluate("history.back()")
    expect(edit).to_have_value("")
    expect(report).not_to_be_attached()
    edit.fill("只在当前历史项显示")
    page.evaluate("history.forward()")
    expect(edit).to_have_value("")
    assert len(posts) == before

    # Simulate a server predating indexed evidence, then an invalid response.
    endpoint = "**/api/audit/verify"
    check_question_hashes(page, edit, report, button, endpoint, result)
    legacy = json.loads(json.dumps(result))
    del legacy["evidence"]
    page.route(endpoint, lambda route: route.fulfill(json=legacy), times=1)
    button("五态示例").click()
    button("核一遍").click()
    report.wait_for()
    assert not report.locator("summary").count()
    expect(report.locator("a")).to_have_count(0)
    expect(copy_claim).not_to_be_attached()
    assert full.text_content() == result["page"]
    # Preserve all other fields but pair a green verdict with a refused answer.
    claims = legacy["report"]["claims"]
    assert claims[0]["verdict"] == "CONSISTENT" and claims[3]["answer"]["refused"]
    claims[0]["answer"] = claims[3]["answer"]
    for invalid in (legacy, {"report": {}, "page": "invalid"}):
        page.route(endpoint, lambda route: route.fulfill(json=invalid), times=1)
        button("核一遍").click()
        button("重新核查").wait_for()
        assert not report.count()
        button("重新核查").click()
        report.wait_for()

    # Hold a genuine response between stages. Fast local servers normally
    # deliver all three records in one paint.
    page.evaluate(r"""first => {
        const original = window.fetch
        window.fetch = (...args) => {
            if (!String(args[0]).endsWith('/verify')) return original(...args)
            window.fetch = original
            return Promise.resolve(new Response(new ReadableStream({
                start(controller) {
                    window.writeFrame = frame => controller.enqueue(
                        new TextEncoder().encode(JSON.stringify(frame) + '\n'))
                    window.writeFrame(first)
                },
                cancel() { window.cancelledStream = true },
            }), {headers: {'Content-Type': 'application/x-ndjson'}}))
        }
    }""", first)
    button("核一遍").click()
    notice = page.get_by_role("status").filter(has_text=first["progress"])
    expect(notice).to_be_visible()
    expect(report).not_to_be_attached()
    page.evaluate("message => window.writeFrame(message)", second)
    notice = page.get_by_role("status").filter(has_text=second["progress"])
    expect(notice).to_be_visible()
    expect(notice).to_be_in_viewport(ratio=1, timeout=1500)
    capture("progress")
    page.evaluate("data => window.writeFrame(data)", result)
    expect(report).not_to_be_attached()
    edit.fill("取消读取尚未结束的核查")
    page.wait_for_function("window.cancelledStream")
    expect(notice).not_to_be_visible()
    expect(report).not_to_be_attached()

    # Only mount one page of a long report. The visible range, filter totals,
    # clipboard and evidence must still refer to the complete server response.
    edit.fill("盈利能力增强；" * 49 + "贵州茅台2023年毛利率91.96%")
    edit.press("Control+Enter")
    report.wait_for()
    rows = report.locator("li")
    expect(rows).to_have_count(24, timeout=1800)
    whole = full.text_content()
    before = len(posts)
    pages = report.get_by_role("navigation", name="声明分页")
    jump = pages.get_by_label("选择声明页码")
    expect(pages).to_contain_text("1–24 / 50")
    expect(pages.get_by_role("button", name="上一页")).to_be_disabled()
    pages.get_by_role("button", name="下一页").press("Enter")
    expect(rows.first).to_have_attribute("value", "25")
    expect(jump).to_have_value("2")
    pages.get_by_role("button", name="上一页").press("Enter")
    expect(jump).to_be_focused(timeout=1200)
    jump.select_option("2")
    pages.get_by_role("button", name="下一页").press("Enter")
    expect(jump).to_be_focused(timeout=1200)
    jump.select_option("2")
    report.get_by_role("button", name="继续到下一页").click()
    expect(pages).to_be_in_viewport()
    expect(rows).to_have_count(2)
    expect(rows.last).to_have_attribute("value", "50")
    expect(pages.get_by_role("button", name="下一页")).to_be_disabled()
    rows.last.locator("summary").click()
    final_proof = rows.last.locator("pre").text_content()
    assert final_proof and final_proof in whole
    button("复制第 50 条证据").click()
    page.wait_for_function("async t => (await navigator.clipboard.readText()) === t", arg=final_proof)
    filters.get_by_role("button", name="不是可核声明").click()
    expect(jump).to_have_value("1")
    expect(pages).to_contain_text("1–24 / 49")
    jump.select_option("3")
    expect(rows).to_have_count(1)
    expect(rows.first).to_have_attribute("value", "49")
    capture("pagination")
    # Search across all pages, keeping original numbers, evidence and download scope.
    find = report.get_by_role("searchbox", name="查找声明原文")
    find.fill("盈 利")
    expect(jump).to_have_value("1")
    expect(pages).to_contain_text("1–24 / 49")
    find.fill("９１．９６％")
    expect(rows).to_have_count(0)
    expect(report).to_contain_text("当前判定下没有匹配")
    expect(pages).not_to_be_attached()
    filters.get_by_role("button", name="全部", exact=False).first.click()
    expect(rows).to_have_count(1)
    expect(rows.first).to_have_attribute("value", "50")
    expect(filters.get_by_role("button", name="一致", exact=False).first).to_contain_text("1")
    find.focus()
    find.evaluate("el => el.scrollIntoView({block:'center'})")
    expect(find).to_be_focused()
    expect(find).to_be_in_viewport(ratio=1)
    expect(button("清除查找")).to_be_in_viewport(ratio=1)
    capture("find")
    rows.first.locator("summary").click()
    expect(rows.first.locator("pre")).to_have_text(final_proof)
    button("复制第 50 条证据").click()
    page.wait_for_function("async t => (await navigator.clipboard.readText()) === t", arg=final_proof)
    find.fill("不存在.?*")
    expect(report).to_contain_text("没有匹配的声明，请修改")
    find.dispatch_event("keydown", {"key": "Escape", "isComposing": True})
    expect(find).to_have_value("不存在.?*")
    find.press("Escape")
    expect(find).to_have_value("")
    expect(jump).to_have_value("1")
    filters.get_by_role("button", name="一致", exact=False).first.click()
    find.fill("其他")
    button("清除查找").click()
    expect(find).to_be_focused()
    expect(rows.first).to_have_attribute("value", "50")
    expect(pages).not_to_be_attached()
    find.fill("毛利率")
    expect(rows.first).to_have_attribute("value", "50")
    assert full.text_content() == whole
    download_report(whole)
    button("复制完整报告").click()
    page.wait_for_function("async t => (await navigator.clipboard.readText()) === t", arg=whole)
    assert len(posts) == before
    button("核一遍").click()
    expect(pages).to_contain_text("1–24 / 50")
    expect(rows.first).to_have_attribute("value", "1")
    expect(find).to_have_value("")

    # An in-flight reply must never replace a new draft.
    pending = []
    page.route(endpoint, lambda route: pending.append(route))
    with page.expect_request(endpoint):
        button("核一遍").click()
    button("正在核查…").wait_for()
    edit.fill("新输入")
    pending[0].abort()
    expect(button("核一遍")).to_be_enabled()
    assert not report.count() and not errors, errors

    # Catalog-only services keep the local picker but offer no detail request.
    def catalog_only(route):
        coverage = route.fetch().json()
        coverage.pop("metric_details", None)
        route.fulfill(json=coverage)

    # React StrictMode can cancel and reissue the initial GET.
    page.route("**/api/audit/coverage", catalog_only)
    page.reload()
    picker.press("Enter")
    metrics.select_option(label="毛利率")
    expect(button("查看指标口径")).not_to_be_attached()
    assert len(metric_requests) == 8
    page.unroute("**/api/audit/coverage", catalog_only)

    # Older coverage responses still offer the original company shortcuts.
    def old_coverage(route):
        coverage = route.fetch().json()
        coverage.pop("metrics", None)
        coverage.pop("metric_details", None)
        route.fulfill(json=coverage)

    page.route("**/api/audit/coverage", old_coverage)
    page.reload()
    edit.wait_for()
    expect(picker).not_to_be_attached()
    page.locator('button[aria-label*="600309"]').first.click()
    expect(edit).to_have_value("600309 2019 年的资产负债率是多少？")
    assert not errors, errors
    assert not external, external
    print(width, theme, "passed", flush=True)
    context.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("agent", type=Path, help="Local finaudit-agent checkout")
    args = parser.parse_args()
    server = [
        sys.executable, "-B", "-c",
        "import sys; sys.path.insert(0, 'src'); from service import api; "
        "api._provider = lambda: None; api.serve('127.0.0.1', 8100)",
    ]
    vite = ["node", "node_modules/vite/bin/vite.js", "--host", "127.0.0.1", "--strictPort"]
    with local_service(server, args.agent, 8100), local_service(vite, ROOT, 5173), sync_playwright() as pw:
        chromium = pw.chromium.launch(executable_path=os.environ.get("CHROMIUM"))
        check(chromium, 1360, "light")
        check(chromium, 375, "dark")
        chromium.close()
