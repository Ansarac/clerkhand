const BULLET = /^[-*] +/u;
const NUMBERED = /^\d+[.)] +/u;
const BOLD = /\*\*(?<inner>[^*\n]+)\*\*/gu;
const CODE = /`(?<inner>[^`\n]+)`/gu;
const URL_TEXT = /\bhttps?:\/\/[^\s<]+[^\s<.,;:!?)\]'"]/gu;
const TABLE_ROW = /^\s*\|.*\|\s*$/u;
const TABLE_DELIMITER = /^\s*\|(?:\s*:?-+:?\s*\|)+\s*$/u;
const CELL = "border:1px solid #999;padding:4px 8px";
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

function tableCells(line: string): string[] {
  return line
    .trim()
    .slice(1, -1)
    .split("|")
    .map((cell) => cell.trim());
}

function formatTable([header = "", , ...rows]: string[]): string {
  const columns = tableCells(header);
  const cell = (tag: string, style: string, value = "") =>
    `<${tag} style="${style}">${formatInline(value)}</${tag}>`;
  const head = columns
    .map((value) =>
      cell("th", `${CELL};background:#f2f2f2;font-weight:bold;text-align:left`, value),
    )
    .join("");
  const body = rows
    .map((row) => {
      const values = tableCells(row);
      return `<tr>${columns.map((_c, i) => cell("td", CELL, values[i])).join("")}</tr>`;
    })
    .join("");
  return `<table style="border-collapse:collapse"><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>`;
}

function isTable(lines: string[]): boolean {
  const delimiter = lines[1] ?? "";
  return (
    TABLE_DELIMITER.test(delimiter) &&
    tableCells(delimiter).length === tableCells(lines[0] ?? "").length &&
    lines.every((line) => TABLE_ROW.test(line))
  );
}

/**
 * Converts a small safe Markdown subset to Outlook HTML: paragraphs, line breaks, `-`/`1.` lists,
 * `**bold**`, `` `code` ``, bare links and `| a | b |` pipe tables (rendered with inline styles, since
 * Outlook may ignore `<style>`). Raw HTML in input is escaped first.
 */
export function toMailHtml(text: string): string {
  return text
    .replace(CRLF, "\n")
    .split(BLANK_LINES)
    .map((block) => block.split("\n").filter((line) => line.trim() !== ""))
    .filter((lines) => lines.length > 0)
    .map((lines) => {
      if (isTable(lines)) {
        return formatTable(lines);
      }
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
