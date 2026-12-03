/**
 * Build a CSV that opens correctly in Excel and Google Sheets.
 *  - Cells are quoted when they need it.
 *  - Text that a spreadsheet could run as a formula (starting with = + - @ or a tab) gets a leading
 *    apostrophe, so a patient called "=HYPERLINK(...)" cannot do anything. Plain numbers and
 *    phone numbers like "+91 98765 43210" are left alone.
 *  - A byte-order mark makes Excel read the file as UTF-8 (names in any script).
 */
const NUMBERISH = /^[+-]?[\d\s().-]+$/;

export function csvCell(v: string | number | boolean | null | undefined): string {
  if (v === null || v === undefined) return "";
  let s = String(v);
  if (typeof v === "string" && /^[=+\-@\t\r]/.test(s) && !NUMBERISH.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function toCsv(headers: string[], rows: (string | number | boolean | null | undefined)[][]): string {
  return "﻿" + [headers, ...rows].map((r) => r.map(csvCell).join(",")).join("\r\n") + "\r\n";
}
