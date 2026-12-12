/** Request a local download only on click. The browser owns the final save dialog. */
export function downloadReport(page: string): boolean {
  try {
    const link = document.createElement("a");
    if (!("download" in link) || typeof URL.revokeObjectURL !== "function") return false;
    // Blob would silently replace unpaired UTF-16 surrogates with U+FFFD.
    if (/[\ud800-\udfff]/u.test(page)) return false;
    const url = URL.createObjectURL(new Blob([page], { type: "text/plain;charset=utf-8" }));
    try {
      link.download = "finaudit-report.txt";
      link.href = url;
      document.body.append(link);
      link.click();
      return true;
    } finally {
      // Give the browser time to open the blob before releasing its reference.
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      link.remove();
    }
  } catch {
    return false;
  }
}
