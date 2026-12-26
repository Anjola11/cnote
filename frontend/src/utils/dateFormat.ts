const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

/**
 * Formats ISO date strings ("YYYY-MM-DD") or yearless date strings ("--MM-DD")
 * into human-readable labels like "May 14, 2025" or "May 14".
 */
export function formatHumanDate(val: string): string {
  if (!val) return '';
  if (val.startsWith('--')) {
    const m = parseInt(val.slice(2, 4), 10);
    const d = parseInt(val.slice(5, 7), 10);
    if (isNaN(m) || isNaN(d) || m < 1 || m > 12 || d < 1 || d > 31) return val;
    return `${MONTH_NAMES[m - 1]} ${d}`;
  }
  const parts = val.split('-');
  if (parts.length !== 3) return val;
  const y = parseInt(parts[0], 10);
  const m = parseInt(parts[1], 10);
  const d = parseInt(parts[2], 10);
  if (isNaN(y) || isNaN(m) || isNaN(d) || m < 1 || m > 12 || d < 1 || d > 31) return val;
  return `${MONTH_NAMES[m - 1]} ${d}, ${y}`;
}
