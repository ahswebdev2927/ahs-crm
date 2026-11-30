/**
 * Formats an import batch timestamp for display in the advertising import UI.
 */
export function formatImportDate(val: Date | number | string): string {
  const d = new Date(val);
  return d.toLocaleDateString("en-IN", {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}
