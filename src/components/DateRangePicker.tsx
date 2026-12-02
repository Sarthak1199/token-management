"use client";

import { useEffect, useRef, useState } from "react";

/** Dates are plain "YYYY-MM-DD" strings (IST calendar days). */
type Props = { from: string; to: string; max: string; onChange: (from: string, to: string) => void };

const pad = (n: number) => String(n).padStart(2, "0");
const ymd = (y: number, m: number, d: number) => `${y}-${pad(m + 1)}-${pad(d)}`;
const parse = (s: string) => {
  const [y, m, d] = s.split("-").map(Number);
  return { y, m: m - 1, d };
};
const WEEK = ["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"];
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const nice = (s: string) => new Date(`${s}T00:00:00Z`).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

/** A small calendar for choosing a start and an end date. Click the start, then the end. */
export default function DateRangePicker({ from, to, max, onChange }: Props) {
  const [open, setOpen] = useState(false);
  const [view, setView] = useState(() => parse(to || from || max));
  const [start, setStart] = useState<string | null>(null); // first click, waiting for the end
  const [hover, setHover] = useState<string | null>(null);
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => !root.current?.contains(e.target as Node) && setOpen(false);
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", away);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("mousedown", away);
      document.removeEventListener("keydown", esc);
    };
  }, [open]);

  const first = new Date(Date.UTC(view.y, view.m, 1));
  const lead = (first.getUTCDay() + 6) % 7; // Monday first
  const days = new Date(Date.UTC(view.y, view.m + 1, 0)).getUTCDate();
  const cells: (string | null)[] = [...Array(lead).fill(null), ...Array.from({ length: days }, (_, i) => ymd(view.y, view.m, i + 1))];
  const maxP = parse(max);
  const nextDisabled = view.y > maxP.y || (view.y === maxP.y && view.m >= maxP.m);

  const move = (delta: number) => {
    const d = new Date(Date.UTC(view.y, view.m + delta, 1));
    setView({ y: d.getUTCFullYear(), m: d.getUTCMonth(), d: 1 });
  };

  function pick(day: string) {
    if (!start) {
      setStart(day);
      return;
    }
    const [a, b] = day < start ? [day, start] : [start, day];
    setStart(null);
    setHover(null);
    setOpen(false);
    onChange(a, b);
  }

  // What to paint as the range: the finished one, or start-to-hover while choosing
  const [rs, re] = start ? [start, hover && hover >= start ? hover : start] : [from, to];
  const label = from && to ? (from === to ? nice(from) : `${nice(from)} to ${nice(to)}`) : "Select dates";

  return (
    <div className="drp" ref={root}>
      <button type="button" className="drp-trigger" aria-haspopup="dialog" aria-expanded={open} onClick={() => { setOpen((o) => !o); setStart(null); }}>
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden><rect x="3" y="5" width="18" height="16" rx="3" /><path d="M3 10h18M8 3v4M16 3v4" /></svg>
        <span>{label}</span>
      </button>

      {open && (
        <div className="drp-pop" role="dialog" aria-label="Choose dates">
          <div className="drp-head">
            <button type="button" className="pgbtn" onClick={() => move(-1)} aria-label="Previous month">‹</button>
            <b className="disp">{MONTHS[view.m]} {view.y}</b>
            <button type="button" className="pgbtn" onClick={() => move(1)} disabled={nextDisabled} aria-label="Next month">›</button>
          </div>
          <div className="drp-grid" role="grid" aria-label={`${MONTHS[view.m]} ${view.y}`}>
            {WEEK.map((w) => <span key={w} className="drp-wd" aria-hidden>{w}</span>)}
            {cells.map((c, i) =>
              c === null ? (
                <span key={`e${i}`} />
              ) : (
                <button
                  key={c}
                  type="button"
                  disabled={c > max}
                  className={`drp-day${rs && re && c >= rs && c <= re ? " in" : ""}${c === rs ? " edge" : ""}${c === re ? " edge" : ""}${c === max ? " today" : ""}`}
                  aria-label={nice(c)}
                  aria-pressed={c === rs || c === re}
                  onMouseEnter={() => start && setHover(c)}
                  onClick={() => pick(c)}
                >
                  {Number(c.slice(8))}
                </button>
              ),
            )}
          </div>
          <p className="drp-hint" role="status">{start ? `From ${nice(start)}. Now choose the last day.` : "Choose the first day, then the last day."}</p>
        </div>
      )}
    </div>
  );
}
