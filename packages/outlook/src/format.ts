const BULLET = /^[-*] +/u;
const NUMBERED = /^\d+[.)] +/u;
const BOLD = /\*\*(?<inner>[^*\n]+)\*\*/gu;
const CODE = /`(?<inner>[^`\n]+)`/gu;
const URL_TEXT = /\bhttps?:\/\/[^\s<]+[^\s<.,;:!?)\]'"]/gu;
const CRLF = /\r\n?/gu;
const BLANK_LINES = /\n{2,}/u;
const ESCAPES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" };

function escapeHtml(value: string): string {
  return value.replace(/[&<>"]/gu, (c) => ESCAPES[c] ?? c);
}

function formatInline(line: string): string {
  return escapeHtml(line)
    .replace(BOLD, (_m, inner: string) => `<b>${inner}</b>`)
    .replace(CODE, (_m, inner: string) => `<code>${inner}</code>`)
    .replace(URL_TEXT, (url) => `<a href="${url}">${url}</a>`);
}

/**
 * Converts a small safe Markdown subset to Outlook HTML: paragraphs, line breaks, `-`/`1.` lists,
 * `**bold**`, `` `code` `` and bare links. Raw HTML in input is escaped first.
 */
export function toMailHtml(text: string): string {
  return text
    .replace(CRLF, "\n")
    .split(BLANK_LINES)
    .map((block) => block.split("\n").filter((line) => line.trim() !== ""))
    .filter((lines) => lines.length > 0)
    .map((lines) => {
      if (lines.every((line) => BULLET.test(line))) {
        return `<ul>${lines.map((l) => `<li>${formatInline(l.replace(BULLET, ""))}</li>`).join("")}</ul>`;
      }
      if (lines.every((line) => NUMBERED.test(line))) {
        return `<ol>${lines.map((l) => `<li>${formatInline(l.replace(NUMBERED, ""))}</li>`).join("")}</ol>`;
      }
      return `<p>${lines.map(formatInline).join("<br>")}</p>`;
    })
    .join("");
}
