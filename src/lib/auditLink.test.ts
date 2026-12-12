import { describe, expect, it } from "vitest";
import { auditLink, auditRoute, MAX_VERIFY_BYTES } from "./auditLink";

const page = "https://alice:password@local.test:8787/app/?session=example#/audit";

describe("复算链接", () => {
  it.each(["#/audit", "#audit"])("keeps the existing %s route", hash => {
    expect(auditRoute(hash)).toEqual({ text: "", invalid: false });
  });

  it.each(["#/", "", "#/audit-other", "#/other?text=hello"])("leaves the batch route alone (%s)", hash => {
    expect(auditRoute(hash)).toBeNull();
  });

  it.each([
    "  贵州茅台 2023 年毛利率是多少？\n第二行\t",
    "1+1 = 2 & # ? = / ( ) 🧾 100% + %E4%BA%BA",
    "  <script>1</script>\n#/audit?text=2&bytes=1",
    "财".repeat(2666) + "ab",
  ])("round trips original UTF-8 including spaces and reserved characters (%#)", text => {
    const target = new URL(auditLink(page, text)!);
    expect(target.href.split("#")[0]).toBe("https://local.test:8787/app/");
    expect(target.hash.startsWith("#/audit?text=")).toBe(true);
    expect(auditRoute(target.hash)).toEqual({ text, invalid: false });
    expect(auditRoute(target.hash.slice(0, -1))?.invalid).toBe(true);
  });

  it.each(["", "   ", "\n", "a".repeat(MAX_VERIFY_BYTES + 1), "\udfff", "a\u0000b"])(
    "does not issue a link for empty, oversize or unrepresentable inputs (%#)", text => {
      expect(auditLink(page, text)).toBeNull();
    },
  );

  it.each([
    "text=abc", "text=%FF&bytes=1", "text=abc&bytes=03", "text=abc&bytes=5",
    "text=abc&text=def&bytes=3", "text=x&bytes=1&auto=1", "text=x&bytes=1&bytes=1",
    "text=%00&bytes=1", "text=%20&bytes=1", "text=" + "a".repeat(8001) + "&bytes=8001",
    "text=%26%23%2F&bytes=2", "next=https://example.org",
  ])("rejects invalid or incomplete links without pre-filling a partial draft (%#)", query => {
    expect(auditRoute("#/audit?" + query)).toEqual({ text: "", invalid: true });
  });
});
