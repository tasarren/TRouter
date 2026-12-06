"use client";

import { useEffect, useRef, useState } from "react";
import PropTypes from "prop-types";
import { cn } from "@/shared/utils/cn";
import { RANGE_PRESETS, rangeLabel } from "./usageRange";

const WEEKDAYS = ["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"];
const monthFmt = new Intl.DateTimeFormat(undefined, { month: "long", year: "numeric" });
const pad = (n) => String(n).padStart(2, "0");
const dayKey = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const sameDay = (a, b) => a && b && dayKey(a) === dayKey(b);
const startOfDay = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const timeOf = (ms) => { const d = new Date(ms); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };

function withTime(day, hhmm) {
  const [h, m] = hhmm.split(":").map(Number);
  const d = startOfDay(day);
  d.setHours(h || 0, m || 0, 0, 0);
  return d.getTime();
}

// Month grid starting on Monday, 6 rows.
function monthDays(month) {
  const first = new Date(month.getFullYear(), month.getMonth(), 1);
  const offset = (first.getDay() + 6) % 7;
  return Array.from({ length: 42 }, (_, i) => new Date(month.getFullYear(), month.getMonth(), 1 - offset + i));
}

// Preset buttons plus a calendar popover for a custom range (start/end day and time).
export default function RangePicker({ value, onChange, disabled = false }) {
  const [open, setOpen] = useState(false);
  const isCustom = value.preset === "custom";

  return (
    <div className="flex w-full flex-wrap items-center gap-1 sm:w-auto">
      <div className="inline-flex flex-wrap items-center gap-0.5 rounded-[10px] bg-surface-2 p-1" role="group" aria-label="Time range">
        {RANGE_PRESETS.map((p) => (
          <button
            key={p.value}
            type="button"
            aria-pressed={value.preset === p.value}
            disabled={disabled}
            onClick={() => onChange({ preset: p.value })}
            className={cn(
              "h-7 shrink-0 rounded-[8px] px-2.5 text-xs font-medium transition-all disabled:opacity-50",
              value.preset === p.value ? "bg-surface text-text-main shadow-sm" : "text-text-muted hover:text-text-main"
            )}
          >
            {p.label}
          </button>
        ))}
        <div className="relative">
          <button
            type="button"
            aria-pressed={isCustom}
            aria-expanded={open}
            aria-haspopup="dialog"
            disabled={disabled}
            onClick={() => setOpen((o) => !o)}
            title="Custom range"
            className={cn(
              "flex h-7 items-center gap-1 rounded-[8px] px-2 text-xs font-medium transition-all disabled:opacity-50",
              isCustom ? "bg-surface text-text-main shadow-sm" : "text-text-muted hover:text-text-main"
            )}
          >
            <span className="material-symbols-outlined text-[16px]">calendar_month</span>
            <span className={isCustom ? "" : "sr-only"}>{isCustom ? rangeLabel(value) : "Custom range"}</span>
          </button>
          {open && (
            <CalendarPopover
              value={value}
              onClose={() => setOpen(false)}
              onApply={(range) => { onChange(range); setOpen(false); }}
            />
          )}
        </div>
      </div>
    </div>
  );
}

RangePicker.propTypes = {
  value: PropTypes.shape({ preset: PropTypes.string.isRequired, from: PropTypes.number, to: PropTypes.number }).isRequired,
  onChange: PropTypes.func.isRequired,
  disabled: PropTypes.bool,
};

function CalendarPopover({ value, onClose, onApply }) {
  const ref = useRef(null);
  const [now] = useState(() => new Date());
  const initialFrom = value.preset === "custom" ? new Date(value.from) : startOfDay(now);
  const initialTo = value.preset === "custom" ? new Date(value.to) : now;
  const [start, setStart] = useState(startOfDay(initialFrom));
  const [end, setEnd] = useState(startOfDay(initialTo));
  const [startTime, setStartTime] = useState(value.preset === "custom" ? timeOf(value.from) : "00:00");
  const [endTime, setEndTime] = useState(value.preset === "custom" ? timeOf(value.to) : "23:59");
  const [month, setMonth] = useState(new Date(initialTo.getFullYear(), initialTo.getMonth(), 1));
  const [picking, setPicking] = useState("start");

  useEffect(() => {
    const onKey = (e) => { if (e.key === "Escape") onClose(); };
    const onDown = (e) => { if (ref.current && !ref.current.contains(e.target)) onClose(); };
    document.addEventListener("keydown", onKey);
    document.addEventListener("mousedown", onDown);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("mousedown", onDown);
    };
  }, [onClose]);

  const pickDay = (day) => {
    if (picking === "start" || (end && day < start)) {
      setStart(day);
      setEnd(day);
      setPicking("end");
    } else {
      setEnd(day);
      setPicking("start");
    }
  };

  const from = withTime(start, startTime);
  const to = Math.min(withTime(end, endTime) + 59_999, now.getTime());
  const valid = from < to;
  const today = startOfDay(now);

  return (
    <div
      ref={ref}
      role="dialog"
      aria-label="Custom time range"
      className="absolute right-0 top-9 z-50 w-[300px] rounded-[14px] border border-border-subtle bg-surface p-3 shadow-[var(--shadow-elev)]"
    >
      <div className="mb-2 flex items-center justify-between">
        <button type="button" aria-label="Previous month" onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() - 1, 1))} className="rounded-md p-1 text-text-muted hover:bg-surface-2 hover:text-text-main">
          <span className="material-symbols-outlined text-[18px]">chevron_left</span>
        </button>
        <span className="text-sm font-medium text-text-main">{monthFmt.format(month)}</span>
        <button
          type="button"
          aria-label="Next month"
          disabled={month.getFullYear() === now.getFullYear() && month.getMonth() === now.getMonth()}
          onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() + 1, 1))}
          className="rounded-md p-1 text-text-muted hover:bg-surface-2 hover:text-text-main disabled:opacity-30"
        >
          <span className="material-symbols-outlined text-[18px]">chevron_right</span>
        </button>
      </div>
      <div className="grid grid-cols-7 gap-0.5 text-center text-[11px] text-text-muted">
        {WEEKDAYS.map((d) => <span key={d} className="py-1">{d}</span>)}
        {monthDays(month).map((day) => {
          const outside = day.getMonth() !== month.getMonth();
          const future = day > today;
          const edge = sameDay(day, start) || sameDay(day, end);
          const inside = day > start && day < end;
          return (
            <button
              key={dayKey(day)}
              type="button"
              disabled={future}
              aria-label={day.toDateString()}
              aria-pressed={edge}
              onClick={() => pickDay(day)}
              className={cn(
                "h-8 rounded-md text-xs transition-colors disabled:cursor-not-allowed disabled:opacity-25",
                edge ? "bg-primary font-semibold text-white" : inside ? "bg-primary/15 text-text-main" : "hover:bg-surface-2",
                outside && !edge && "text-text-muted/60",
                sameDay(day, today) && !edge && "font-semibold text-primary"
              )}
            >
              {day.getDate()}
            </button>
          );
        })}
      </div>
      <div className="mt-3 grid grid-cols-2 gap-2 text-xs">
        <label className="flex flex-col gap-1 text-text-muted">
          From {dayKey(start)}
          <input type="time" value={startTime} onChange={(e) => setStartTime(e.target.value)} className="h-8 rounded-md border border-border-subtle bg-surface px-2 text-text-main" />
        </label>
        <label className="flex flex-col gap-1 text-text-muted">
          To {dayKey(end)}
          <input type="time" value={endTime} onChange={(e) => setEndTime(e.target.value)} className="h-8 rounded-md border border-border-subtle bg-surface px-2 text-text-main" />
        </label>
      </div>
      <p className="mt-2 text-[11px] text-text-muted">
        {picking === "end" ? "Pick the end day." : "Pick the start day."}
        {!valid && <span className="ml-1 text-red-500">Start must be before end.</span>}
      </p>
      <div className="mt-3 flex justify-end gap-2">
        <button type="button" onClick={onClose} className="h-8 rounded-md px-3 text-xs text-text-muted hover:bg-surface-2 hover:text-text-main">Cancel</button>
        <button
          type="button"
          disabled={!valid}
          onClick={() => onApply({ preset: "custom", from, to })}
          className="h-8 rounded-md bg-primary px-3 text-xs font-medium text-white disabled:opacity-50"
        >
          Apply
        </button>
      </div>
    </div>
  );
}

CalendarPopover.propTypes = {
  value: PropTypes.object.isRequired,
  onClose: PropTypes.func.isRequired,
  onApply: PropTypes.func.isRequired,
};
