"""Optional end-to-end check against a local finaudit-agent checkout, with models off."""

import argparse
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


def check(browser, width, theme):
    context = browser.new_context(
        viewport={"width": width, "height": 880}, color_scheme=theme, reduced_motion="reduce",
        device_scale_factor=2 if width == 1360 else 1,
    )
    context.grant_permissions(["clipboard-read", "clipboard-write"], origin=ORIGIN)
    page = context.new_page()
    errors, posts = [], []
    page.on("pageerror", lambda error: errors.append(error))
    page.on("request", lambda req: posts.append(req.url) if req.method == "POST" else None)
    page.goto(ORIGIN + "/#/audit")
    edit = page.locator("textarea")
    report = page.get_by_role("article", name="核查报告")
    full = page.get_by_label("完整核查报告原文")
    fingerprints = report.locator("summary").filter(has_text="核对年报 PDF 指纹")

    def button(name):
        return page.get_by_role("button", name=name, exact=True)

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

    page.locator("section summary").filter(has_text="合成样例").first.click()
    page.locator('button[aria-label*="900001"]').first.click()
    edit.press("Control+Enter")
    report.wait_for()
    assert "合成样例" in report.locator("header").inner_text()
    expect(fingerprints).not_to_be_attached()

    button("五态示例").click()
    expect(report).not_to_be_attached()
    with page.expect_response("**/api/audit/verify") as api:
        button("核一遍").click()
    result = api.value.json()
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
    fingerprints.press("Enter")

    filters = page.get_by_role("group", name="按判定筛选")
    filters.get_by_role("button", name="不一致").click()
    assert report.locator("li").count() == 1
    assert_contrast(report.locator("li").get_by_text("3.", exact=True))
    report.locator("li[value='3'] summary").press("Enter")
    snippet = report.locator("li pre").text_content()
    assert snippet == result["evidence"][2] and "4.623892" in snippet
    capture("evidence")
    button("复制完整报告").click()
    page.wait_for_function("""async () => (await navigator.clipboard.readText()) ===
        document.querySelector('pre[aria-label=完整核查报告原文]').textContent""")
    button("清空").click()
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

    # Simulate a server predating indexed evidence, then an invalid response.
    endpoint = "**/api/audit/verify"
    legacy = {key: value for key, value in result.items() if key != "evidence"}
    page.route(endpoint, lambda route: route.fulfill(json=legacy), times=1)
    button("五态示例").click()
    button("核一遍").click()
    report.wait_for()
    assert not report.locator("summary").count()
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

    # Older coverage responses still offer the original company shortcuts.
    def old_coverage(route):
        coverage = route.fetch().json()
        coverage.pop("metrics", None)
        route.fulfill(json=coverage)

    page.route("**/api/audit/coverage", old_coverage)
    page.reload()
    edit.wait_for()
    expect(picker).not_to_be_attached()
    page.locator('button[aria-label*="600309"]').first.click()
    expect(edit).to_have_value("600309 2019 年的资产负债率是多少？")
    assert not errors, errors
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
