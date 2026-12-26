import { useState, useEffect, useMemo, useRef } from 'react';
import './DatePicker.css';

interface DatePickerProps {
  id?: string;
  ariaLabelledBy?: string;
  includeYear: boolean;
  minDate?: string | null; // "YYYY-MM-DD" or "--MM-DD"
  maxDate?: string | null; // "YYYY-MM-DD" or "--MM-DD"
  value?: string;          // "YYYY-MM-DD" or "--MM-DD"
  onChange: (value: string) => void;
  error?: boolean;
  compact?: boolean;
  surface?: 'default' | 'light';
}

const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

function stripLeadingZero(s?: string): string {
  if (!s) return '';
  const n = parseInt(s, 10);
  return isNaN(n) ? '' : String(n);
}

function parseDateParts(value: string | undefined, includeYear: boolean) {
  if (!value) return { year: '', month: '', day: '' };
  if (value.startsWith('--')) {
    const parts = value.split('-');
    return {
      year: '',
      month: parts.length >= 4 ? stripLeadingZero(parts[2]) : '',
      day: parts.length >= 4 ? stripLeadingZero(parts[3]) : '',
    };
  }
  const parts = value.split('-');
  return {
    year: includeYear ? (parts[0] || '') : '',
    month: parts.length >= 3 ? stripLeadingZero(parts[1]) : '',
    day: parts.length >= 3 ? stripLeadingZero(parts[2]) : '',
  };
}

export default function DatePicker({
  id,
  ariaLabelledBy,
  includeYear,
  minDate,
  maxDate,
  value,
  onChange,
  error,
  compact = false,
  surface = 'default',
}: DatePickerProps) {
  const getMaxDays = (monthVal: string, yearVal: string) => {
    const m = parseInt(monthVal, 10);
    if (isNaN(m)) return 31;
    if (m === 2) {
      if (includeYear && yearVal) {
        const y = parseInt(yearVal, 10);
        const isLeap = y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0);
        return isLeap ? 29 : 28;
      }
      // Without year or before year is selected, allow 29 to support leap birthdays
      return 29;
    }
    if ([4, 6, 9, 11].includes(m)) return 30;
    return 31;
  };

  const initialParts = parseDateParts(value, includeYear);
  const [selectedYear, setSelectedYear] = useState(initialParts.year);
  const [selectedMonth, setSelectedMonth] = useState(initialParts.month);
  const [selectedDay, setSelectedDay] = useState(initialParts.day);

  // Track last value emitted internally so partial selections aren't wiped by parent returning ""
  const lastEmittedRef = useRef<string>(value || '');

  useEffect(() => {
    const normalized = value || '';
    if (normalized === lastEmittedRef.current) return;
    lastEmittedRef.current = normalized;
    const next = parseDateParts(normalized, includeYear);
    setSelectedYear(next.year);
    setSelectedMonth(next.month);
    setSelectedDay(next.day);
  }, [value, includeYear]);

  const today = useMemo(() => {
    const d = new Date();
    return {
      year: d.getFullYear(),
      month: d.getMonth() + 1,
      day: d.getDate(),
    };
  }, []);

  // Free by default: only apply min/max constraints when explicitly provided
  const limits = useMemo(() => {
    let minY: number | null = null;
    let minM: number | null = null;
    let minD: number | null = null;

    let maxY: number | null = null;
    let maxM: number | null = null;
    let maxD: number | null = null;

    if (includeYear) {
      if (minDate && !minDate.startsWith('--')) {
        const parts = minDate.split('-').map(Number);
        if (parts.length === 3 && parts.every(n => !isNaN(n))) {
          [minY, minM, minD] = parts;
        }
      }
      if (maxDate && !maxDate.startsWith('--')) {
        const parts = maxDate.split('-').map(Number);
        if (parts.length === 3 && parts.every(n => !isNaN(n))) {
          [maxY, maxM, maxD] = parts;
        }
      }
    } else {
      if (minDate && minDate.startsWith('--')) {
        const parts = minDate.split('-');
        if (parts.length === 4) {
          const m = Number(parts[2]);
          const d = Number(parts[3]);
          if (!isNaN(m) && !isNaN(d)) {
            minM = m;
            minD = d;
          }
        }
      }
      if (maxDate && maxDate.startsWith('--')) {
        const parts = maxDate.split('-');
        if (parts.length === 4) {
          const m = Number(parts[2]);
          const d = Number(parts[3]);
          if (!isNaN(m) && !isNaN(d)) {
            maxM = m;
            maxD = d;
          }
        }
      }
    }

    return { minY, minM, minD, maxY, maxM, maxD };
  }, [includeYear, minDate, maxDate]);

  const years = useMemo(() => {
    if (!includeYear) return [];
    let startYear = limits.minY ?? Math.min(1900, today.year - 100);
    let endYear = limits.maxY ?? today.year + 20;
    if (startYear > endYear) {
      startYear = Math.min(1900, today.year - 100);
      endYear = today.year + 20;
    }
    const list: number[] = [];
    for (let y = endYear; y >= startYear; y--) {
      list.push(y);
    }
    return list;
  }, [includeYear, limits.minY, limits.maxY, today.year]);

  const months = useMemo(() => Array.from({ length: 12 }, (_, i) => i + 1), []);

  const daysInMonth = useMemo(() => {
    return getMaxDays(selectedMonth, selectedYear);
  }, [includeYear, selectedMonth, selectedYear]);

  const days = useMemo(() => {
    return Array.from({ length: daysInMonth }, (_, i) => i + 1);
  }, [daysInMonth]);

  // Clamp month and day into valid [minDate, maxDate] bounds and calendar limits
  const clampMonthAndDay = (yStr: string, mStr: string, dStr: string) => {
    let m = mStr;
    let d = dStr;

    if (includeYear && yStr) {
      const y = parseInt(yStr, 10);
      if (m) {
        const mNum = parseInt(m, 10);
        if (limits.minY !== null && y === limits.minY && limits.minM !== null && mNum < limits.minM) {
          m = String(limits.minM);
        }
        if (limits.maxY !== null && y === limits.maxY && limits.maxM !== null && mNum > limits.maxM) {
          m = String(limits.maxM);
        }
      }
    } else if (!includeYear && m) {
      const mNum = parseInt(m, 10);
      if (limits.minM !== null && mNum < limits.minM) m = String(limits.minM);
      if (limits.maxM !== null && mNum > limits.maxM) m = String(limits.maxM);
    }

    if (d) {
      const maxCalendarDays = getMaxDays(m, yStr);
      let dNum = parseInt(d, 10);
      if (dNum > maxCalendarDays) dNum = maxCalendarDays;

      if (includeYear && yStr && m) {
        const y = parseInt(yStr, 10);
        const mNum = parseInt(m, 10);
        if (
          limits.minY !== null && y === limits.minY &&
          limits.minM !== null && mNum === limits.minM &&
          limits.minD !== null && dNum < limits.minD
        ) {
          dNum = limits.minD;
        }
        if (
          limits.maxY !== null && y === limits.maxY &&
          limits.maxM !== null && mNum === limits.maxM &&
          limits.maxD !== null && dNum > limits.maxD
        ) {
          dNum = limits.maxD;
        }
      } else if (!includeYear && m) {
        const mNum = parseInt(m, 10);
        if (limits.minM !== null && mNum === limits.minM && limits.minD !== null && dNum < limits.minD) {
          dNum = limits.minD;
        }
        if (limits.maxM !== null && mNum === limits.maxM && limits.maxD !== null && dNum > limits.maxD) {
          dNum = limits.maxD;
        }
      }

      if (dNum > maxCalendarDays) dNum = maxCalendarDays;
      if (dNum < 1) dNum = 1;
      d = String(dNum);
    }

    return { m, d };
  };

  const emitSelection = (y: string, m: string, d: string) => {
    let next = '';
    if (includeYear) {
      if (y && m && d) {
        next = `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`;
      }
    } else if (m && d) {
      next = `--${m.padStart(2, '0')}-${d.padStart(2, '0')}`;
    }
    lastEmittedRef.current = next;
    onChange(next);
  };

  const updateMonth = (mRaw: string) => {
    const { m, d } = clampMonthAndDay(selectedYear, mRaw, selectedDay);
    setSelectedMonth(m);
    if (d !== selectedDay) setSelectedDay(d);
    emitSelection(selectedYear, m, d);
  };

  const updateYear = (yRaw: string) => {
    setSelectedYear(yRaw);
    const { m, d } = clampMonthAndDay(yRaw, selectedMonth, selectedDay);
    if (m !== selectedMonth) setSelectedMonth(m);
    if (d !== selectedDay) setSelectedDay(d);
    emitSelection(yRaw, m, d);
  };

  const updateDay = (dRaw: string) => {
    const { m, d } = clampMonthAndDay(selectedYear, selectedMonth, dRaw);
    if (m !== selectedMonth) setSelectedMonth(m);
    setSelectedDay(d);
    emitSelection(selectedYear, m, d);
  };

  const isYearDisabled = (y: number) => {
    if (limits.minY !== null && y < limits.minY) return true;
    if (limits.maxY !== null && y > limits.maxY) return true;
    return false;
  };

  const isMonthDisabled = (m: number) => {
    if (includeYear && selectedYear) {
      const y = parseInt(selectedYear, 10);
      if (limits.minY !== null && y === limits.minY && limits.minM !== null && m < limits.minM) return true;
      if (limits.maxY !== null && y === limits.maxY && limits.maxM !== null && m > limits.maxM) return true;
    } else if (!includeYear) {
      if (limits.minM !== null && m < limits.minM) return true;
      if (limits.maxM !== null && m > limits.maxM) return true;
    }
    return false;
  };

  const isDayDisabled = (d: number) => {
    if (includeYear && selectedYear && selectedMonth) {
      const y = parseInt(selectedYear, 10);
      const m = parseInt(selectedMonth, 10);
      if (limits.minY !== null && y === limits.minY && limits.minM !== null && m === limits.minM && limits.minD !== null && d < limits.minD) return true;
      if (limits.maxY !== null && y === limits.maxY && limits.maxM !== null && m === limits.maxM && limits.maxD !== null && d > limits.maxD) return true;
    } else if (!includeYear && selectedMonth) {
      const m = parseInt(selectedMonth, 10);
      if (limits.minM !== null && m === limits.minM && limits.minD !== null && d < limits.minD) return true;
      if (limits.maxM !== null && m === limits.maxM && limits.maxD !== null && d > limits.maxD) return true;
    }
    return false;
  };

  const rowClass = [
    'date-picker-row',
    error ? 'date-picker-row--error' : '',
    compact ? 'date-picker-row--compact' : '',
    surface === 'light' ? 'date-picker-row--light' : '',
  ].filter(Boolean).join(' ');

  return (
    <div id={id} role="group" aria-labelledby={ariaLabelledBy} className={rowClass}>
      <div className="date-picker-col date-picker-col--month">
        <select
          className="date-picker-select"
          aria-label="Month"
          aria-invalid={error || undefined}
          value={selectedMonth}
          onChange={(e) => updateMonth(e.target.value)}
        >
          <option value="">Month</option>
          {months.map((m) => (
            <option key={m} value={String(m)} disabled={isMonthDisabled(m)}>
              {MONTH_NAMES[m - 1]}
            </option>
          ))}
        </select>
      </div>

      <div className="date-picker-col date-picker-col--day">
        <select
          className="date-picker-select"
          aria-label="Day"
          aria-invalid={error || undefined}
          value={selectedDay}
          onChange={(e) => updateDay(e.target.value)}
        >
          <option value="">Day</option>
          {days.map((d) => (
            <option key={d} value={String(d)} disabled={isDayDisabled(d)}>
              {d}
            </option>
          ))}
        </select>
      </div>

      {includeYear && (
        <div className="date-picker-col date-picker-col--year">
          <select
            className="date-picker-select"
            aria-label="Year"
            aria-invalid={error || undefined}
            value={selectedYear}
            onChange={(e) => updateYear(e.target.value)}
          >
            <option value="">Year</option>
            {years.map((y) => (
              <option key={y} value={String(y)} disabled={isYearDisabled(y)}>
                {y}
              </option>
            ))}
          </select>
        </div>
      )}
    </div>
  );
}
