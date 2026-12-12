import type { Claim, Verdict } from "./auditApi";

function lookupText(text: string) {
  return text.normalize("NFKC").replace(/[\p{White_Space}\uFEFF]/gu, "").toLowerCase();
}

/** Keep source indices for evidence and numbering. The search never edits the report. */
export function filterClaims(
  claims: readonly Pick<Claim, "text" | "verdict">[],
  query: string,
  filter: Verdict | null,
) {
  const term = lookupText(query);
  const counts: Record<Verdict, number> = {
    CONSISTENT: 0, INCONSISTENT: 0, AMBIGUOUS_BASIS: 0, NOT_CHECKABLE: 0, NOT_COVERED: 0,
  };
  const indices: number[] = [];
  let total = 0;
  claims.forEach(({ text, verdict }, index) => {
    if (term && !lookupText(text).includes(term)) return;
    counts[verdict]++;
    total++;
    if (!filter || verdict === filter) indices.push(index);
  });
  return { indices, counts, total, searching: !!term };
}
