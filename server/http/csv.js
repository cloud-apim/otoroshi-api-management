// A table as CSV, the shape the spreadsheet takes ({ columns: [{ header }], rows: [[cell…]] }): a header
// line, a line per row, CRLF, a cell quoted when it must be. A text a spreadsheet would read as a formula
// (=, +, -, @…) stays a text; a date is written as its ISO instant.
export const csvCell = (v) => {
  if (v === null || v === undefined) return '';
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? '' : v.toISOString();
  if (typeof v === 'number') return String(v);
  const s = /^[=+\-@\t\r]/.test(String(v)) ? `'${v}` : String(v);
  return /[",\n\r;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export function csv({ columns, rows }) {
  return [columns.map((c) => csvCell(c.header)), ...rows.map((r) => r.map(csvCell))].map((r) => r.join(',')).join('\r\n') + '\r\n';
}
