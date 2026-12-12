/** The server checks the decoded text, including line breaks, in UTF-8 bytes. */
export const MAX_VERIFY_BYTES = 8000;
const encoder = new TextEncoder();
export type AuditDraft = { text: string; invalid: boolean };

function size(text: string) {
  if (!text.trim() || text.includes("\0")) return 0;
  const bytes = encoder.encode(text).length;
  return bytes <= MAX_VERIFY_BYTES ? bytes : 0;
}

// Only the submitted public text travels in the fragment. Never propagate
// credentials, search parameters or the prior hash from the current address.
export function auditLink(page: string, text: string): string | null {
  const bytes = size(text);
  if (!bytes) return null;
  try {
    const link = new URL(page);
    if (link.protocol !== "https:" && link.protocol !== "http:") return null;
    link.username = link.password = link.search = "";
    link.hash = `/audit?text=${encodeURIComponent(text)}&bytes=${bytes}`;
    return link.href;
  } catch {
    return null;
  }
}

// The trailing count detects links cut short by a messaging client. It does
// not authenticate the sender. Treat the whole draft as untrusted text.
export function auditRoute(hash: string): AuditDraft | null {
  if (hash === "#/audit" || hash === "#audit") return { text: "", invalid: false };
  if (!hash.startsWith("#/audit?")) return null;
  const invalid = { text: "", invalid: true };
  if (hash.length > MAX_VERIFY_BYTES * 3 + 48) return invalid;
  const match = /^#\/audit\?text=([^&#]+)&bytes=([1-9]\d{0,3})$/.exec(hash);
  if (!match) return invalid;
  try {
    const text = decodeURIComponent(match[1]);
    return size(text) === Number(match[2]) ? { text, invalid: false } : invalid;
  } catch {
    return invalid;
  }
}
