"use client";

import Image from "next/image";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import DateRangePicker from "./DateRangePicker";
import Pager, { PAGE_SIZE } from "./Pager";
import type { ConsultedResult, StaffRow, StaffState } from "@/lib/server/staff";
import { VISIT_TYPES, type BookingState, type VisitType } from "@/lib/domain/types";
import { DAY_NAMES, formatClock, formatDuration, formatMinutes, istParts } from "@/lib/time";

const POLL_MS = 3000;
const LEADS = [0, 15, 30, 45, 60, 90, 120];

const PILL: Record<BookingState, { cls: string; text: string }> = {
  open: { cls: "s-open", text: "Tokens open" },
  early_booking: { cls: "s-open", text: "Tokens open" },
  bookings_stopped: { cls: "s-closed", text: "Tokens closed" },
  before_window: { cls: "s-closed", text: "Tokens closed" },
  day_closed: { cls: "s-closed", text: "Tokens closed" },
  paused: { cls: "s-paused", text: "Token system off" },
};

type Row = { o: string; c: string };
type Draft = Record<number, Row[]>;

const toDraft = (s: StaffState): Draft =>
  Object.fromEntries(s.schedule.map((d) => [d.day, [0, 1].map((i) => ({ o: d.rows[i]?.opens ?? "", c: d.rows[i]?.closes ?? "" }))]));

const mins = (t: string) => {
  const [h, m] = t.split(":").map(Number);
  return h * 60 + m;
};

/** Problem with a day's rows, or null. Half-filled rows are "not finished yet", not saved. */
function dayProblem(rows: Row[]): string | null {
  const full = rows.filter((r) => r.o && r.c);
  if (rows.some((r) => !!r.o !== !!r.c)) return "Set both times.";
  if (full.some((r) => mins(r.c) <= mins(r.o))) return "Closing must be after opening.";
  const sorted = [...full].sort((a, b) => mins(a.o) - mins(b.o));
  if (sorted.length === 2 && mins(sorted[1].o) < mins(sorted[0].c)) return "The two timings cannot overlap.";
  return null;
}

export default function ClinicApp({ initial }: { initial: StaffState }) {
  const router = useRouter();
  const [s, setS] = useState(initial);
  const [clock, setClock] = useState(initial.serverNow);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<{ kind: "remove"; row: StaffRow } | { kind: "skip"; row: Pick<StaffRow, "tokenId" | "tokenNo" | "name"> } | { kind: "next"; servingId: string | null } | null>(null);
  const [copied, setCopied] = useState(false);
  const [draft, setDraft] = useState<Draft>(() => toDraft(initial));
  const [saveNote, setSaveNote] = useState("");
  const [leads, setLeads] = useState({ open: initial.settings.bookingOpenLeadMin, stop: initial.settings.bookingStopLeadMin });
  /** True while the opening-times card has edits that are not saved, so refreshes do not overwrite them. */
  const dirty = useRef(false);
  const received = useRef({ server: initial.serverNow, local: 0 });
  const dialogRef = useRef<HTMLDialogElement>(null);

  // Consulted patients (history)
  type Range = "today" | "7d" | "30d" | "custom";
  const [range, setRange] = useState<Range>("today");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [consulted, setConsulted] = useState<ConsultedResult | null>(null);
  const [histError, setHistError] = useState("");
  const [hPage, setHPage] = useState(1);
  const [qPage, setQPage] = useState(1);

  const devNow = () => new URLSearchParams(location.search).get("devNow");
  const q = () => (devNow() ? `?devNow=${encodeURIComponent(devNow()!)}` : "");

  const apply = useCallback((next: StaffState) => {
    received.current = { server: next.serverNow, local: Date.now() };
    setS(next);
    setClock(next.serverNow);
    if (!dirty.current) {
      setDraft(toDraft(next));
      setLeads({ open: next.settings.bookingOpenLeadMin, stop: next.settings.bookingStopLeadMin });
    }
  }, []);

  const call = useCallback(
    async (path: string, method: "GET" | "POST" | "PUT", body?: unknown): Promise<boolean> => {
      try {
        const res = await fetch(`${path}${q()}`, {
          method,
          cache: "no-store",
          headers: body !== undefined ? { "content-type": "application/json" } : {},
          body: body !== undefined ? JSON.stringify(body) : undefined,
        });
        if (res.status === 401) {
          router.replace("/clinic/login");
          return false;
        }
        const d = await res.json();
        if (!res.ok) {
          setError(d.message ?? "Something went wrong.");
          return false;
        }
        setError("");
        apply(d.state);
        return true;
      } catch {
        setError("Could not reach the server. Trying again…");
        return false;
      }
    },
    [apply, router],
  );

  useEffect(() => {
    received.current.local = Date.now();
    const poll = setInterval(() => document.visibilityState === "visible" && !busy && void call("/api/staff/state", "GET"), POLL_MS);
    const tick = setInterval(() => setClock(received.current.server + (Date.now() - received.current.local)), 10_000);
    return () => {
      clearInterval(poll);
      clearInterval(tick);
    };
  }, [call, busy]);

  const seen = s.summary.seen;
  useEffect(() => {
    if (range === "custom" && (!from || !to)) return;
    let cancelled = false;
    (async () => {
      const qs = new URLSearchParams({ range, ...(range === "custom" ? { from, to } : {}) });
      const dn = new URLSearchParams(location.search).get("devNow");
      if (dn) qs.set("devNow", dn);
      try {
        const res = await fetch(`/api/staff/consulted?${qs}`, { cache: "no-store" });
        if (res.status === 401) return router.replace("/clinic/login");
        const d = await res.json();
        if (cancelled) return;
        if (!res.ok) return setHistError(d.message ?? "Could not load the list.");
        setHistError("");
        setConsulted(d.consulted);
      } catch {
        if (!cancelled) setHistError("Could not reach the server.");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [range, from, to, seen, router]);
  useEffect(() => setHPage(1), [range, from, to]);
  // If the queue shrinks while someone is on a later page, step back.
  useEffect(() => setQPage((p) => Math.min(p, Math.max(1, Math.ceil(s.queue.length / PAGE_SIZE)))), [s.queue.length]);

  async function act(path: string, body: unknown = {}) {
    setBusy(true);
    await call(path, "POST", body);
    setBusy(false);
  }

  // Confirmation dialog for Remove
  useEffect(() => {
    const d = dialogRef.current;
    if (!d) return;
    if (confirm && !d.open) d.showModal();
    if (!confirm && d.open) d.close();
  }, [confirm]);

  async function logout() {
    await fetch("/api/staff/logout", { method: "POST" });
    router.replace("/clinic/login");
    router.refresh();
  }

  // ---------- Opening times: edit freely, then press Save ----------
  const scheduleKey = (d: Draft) => JSON.stringify(Object.entries(d).map(([day, rows]) => [day, rows.filter((r) => r.o && r.c).map((r) => `${r.o}-${r.c}`)]));
  const scheduleChanged = scheduleKey(draft) !== scheduleKey(toDraft(s));
  const leadsChanged = leads.open !== s.settings.bookingOpenLeadMin || leads.stop !== s.settings.bookingStopLeadMin;
  const unsaved = scheduleChanged || leadsChanged;
  const hasProblem = Object.values(draft).some((rows) => dayProblem(rows));

  function edit(next: Draft) {
    dirty.current = true;
    setSaveNote("");
    setDraft(next);
  }
  const editDraft = (day: number, i: number, key: "o" | "c", value: string) => edit({ ...draft, [day]: draft[day].map((r, k) => (k === i ? { ...r, [key]: value } : r)) });
  function clearRow(day: number, i: number) {
    const rows = draft[day].map((r, k) => (k === i ? { o: "", c: "" } : r));
    edit({ ...draft, [day]: rows[0].o || rows[0].c ? rows : [rows[1], rows[0]] });
  }
  const copyToAll = (day: number) => edit(Object.fromEntries(Object.keys(draft).map((d) => [Number(d), draft[day].map((r) => ({ ...r }))])));
  function changeLead(key: "open" | "stop", value: number) {
    dirty.current = true;
    setSaveNote("");
    setLeads((l) => ({ ...l, [key]: value }));
  }

  function discardChanges() {
    dirty.current = false;
    setSaveNote("");
    setDraft(toDraft(s));
    setLeads({ open: s.settings.bookingOpenLeadMin, stop: s.settings.bookingStopLeadMin });
  }

  async function saveOpeningTimes() {
    if (hasProblem || !unsaved) return;
    const days = Object.entries(draft).map(([day, rows]) => ({
      day: Number(day),
      rows: rows.filter((r) => r.o && r.c).map((r) => ({ opens: r.o, closes: r.c })),
    }));
    setBusy(true);
    setSaveNote("Saving…");
    dirty.current = false; // let the saved values replace the drafts
    let ok = true;
    if (leadsChanged) ok = await call("/api/staff/settings", "PUT", { bookingOpenLeadMin: leads.open, bookingStopLeadMin: leads.stop });
    if (ok && scheduleChanged) ok = await call("/api/staff/schedule", "PUT", { days });
    setBusy(false);
    if (ok) {
      setSaveNote("Saved");
      setTimeout(() => setSaveNote(""), 4000);
    } else {
      dirty.current = true; // keep what was typed so it can be tried again
      setSaveNote("");
    }
  }

  async function copyLink() {
    try {
      await navigator.clipboard.writeText(s.customerUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setError("Could not copy here. Select the link text and copy it.");
    }
  }

  // ---------- Derived ----------
  const { serving, nextUp, summary } = s;
  const today = istParts(clock).dow;
  const stateText: Record<BookingState, string> = {
    open: summary.bookingStopsAt ? `Open. New tokens stop at ${formatClock(summary.bookingStopsAt)}.` : "Open.",
    early_booking: summary.clinicOpensAt ? `Bookings are open. The clinic opens at ${formatClock(summary.clinicOpensAt)}.` : "Bookings are open.",
    bookings_stopped: "Bookings are closed for this session. The queue carries on.",
    before_window: "Bookings open by themselves at the time set below.",
    day_closed: "The clinic is closed. Bookings open by themselves using the timings below.",
    paused: "The token system is off. No new tokens are given. People already in the queue keep their place.",
  };
  const bookHours = (r: Row) =>
    r.o && r.c && mins(r.c) > mins(r.o)
      ? `Bookings ${formatMinutes(Math.max(0, mins(r.o) - leads.open))} to ${formatMinutes(mins(r.c) - leads.stop)}`
      : null;

  return (
    <>
      <header className="nav">
        <div className="wrap between">
          <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
            <Image src="/logo.webp" alt="Dr. Lipy Gupta" width={514} height={141} priority className="logo" />
            <span className="navtag">Reception</span>
          </div>
          <button className="btn ghost small" onClick={logout}>Log out</button>
        </div>
      </header>

      <main>
        <div className="wrap">
          {error && <p role="alert" className="note warn" style={{ marginBottom: 12 }}>{error}</p>}
          <div className="grid">
            {/* 1. Now serving */}
            <section className="card act" aria-label="Now serving">
              <div className="act-top">
                <div>
                  <div className="now-label">Now serving</div>
                  {serving ? <div className="actnum">#{serving.tokenNo}</div> : <div className="actnum" style={{ fontSize: 40 }}>{s.active && !summary.seen && summary.clinicOpensAt && clock < summary.clinicOpensAt ? "Not started" : "No one"}</div>}
                </div>
                <div className="actinfo">
                  {serving ? (
                    <>
                      <b style={{ fontSize: 21 }}>{serving.name}</b>
                      <div className="muted num">
                        {serving.phone} · {serving.patientCode} · {serving.visitType}
                        {(serving.age !== null || serving.gender) && <> · {[serving.age !== null ? `${serving.age} yrs` : null, serving.gender].filter(Boolean).join(", ")}</>}
                      </div>
                    </>
                  ) : (
                    <span className="muted">{s.active ? "The room is free." : "No session is running."}</span>
                  )}
                  <div style={{ marginTop: 8 }}>
                    {nextUp ? <><span className="muted">Next up</span> <b>#{nextUp.tokenNo}</b> {nextUp.name}</> : <span className="muted">Queue is empty.</span>}
                  </div>
                </div>
                <div className="expected">
                  <span className="now-label">Expected finish</span>
                  <b className="disp num">{summary.expectedFinishAt ? formatClock(summary.expectedFinishAt) : "—"}</b>
                </div>
              </div>
              <div className="actbtns">
                <button className="btn big" disabled={busy || !s.active || (!serving && !nextUp)} onClick={() => setConfirm({ kind: "next", servingId: serving?.tokenId ?? null })}>{serving ? "Done, call next" : "Call next"}</button>
                <button className="btn ghost big" disabled={busy || !serving} onClick={() => act("/api/staff/queue/hold", { servingId: serving?.tokenId ?? null })}>Hold this token</button>
                <button className="btn danger big" disabled={busy || !serving} onClick={() => serving && setConfirm({ kind: "skip", row: serving })}>Skip this token</button>
              </div>
            </section>

            {/* 2. Summary */}
            <div className="sumstrip" aria-label="Queue summary">
              <div><span>Waiting</span><b>{summary.waiting}</b></div>
              <div><span>On hold</span><b>{summary.held}</b></div>
              <div><span>Patients attended so far</span><b>{summary.seen}</b></div>
              <div><span>Bookings stop</span><b>{s.active && summary.bookingStopsAt ? formatClock(summary.bookingStopsAt) : "—"}</b></div>
              <div><span>Clinic closes</span><b>{summary.clinicClosesAt ? formatClock(summary.clinicClosesAt) : "—"}</b></div>
            </div>

            {/* 3. Token system + QR */}
            <div className="grid g2">
              <section className="card">
                <h2 style={{ margin: "0 0 6px" }}>Token system</h2>
                <div className="row">
                  <span className={`pill ${PILL[s.state].cls}`}>{PILL[s.state].text}</span>
                  <div className="inline">
                    <b>{s.systemOn ? "On" : "Off"}</b>
                    <button className="sw" role="switch" aria-checked={s.systemOn} aria-label="Token system" disabled={busy} onClick={() => act("/api/staff/system", { on: !s.systemOn })} />
                  </div>
                </div>
                <p className="muted" style={{ margin: 0, fontSize: 14 }}>{stateText[s.state]}</p>
                <p className="muted num" style={{ margin: "10px 0 0", fontSize: 13 }}>Clinic time {formatClock(clock)}</p>
              </section>

              <section className="card">
                <h2 style={{ margin: "0 0 10px" }}>Clinic QR</h2>
                <div className="qrcard">
                  <div className="qrimg">{/* eslint-disable-next-line @next/next/no-img-element */}<img src="/api/staff/qr?format=svg" alt="QR code that opens the customer token page" width={180} height={180} /></div>
                  <div style={{ flex: 1, minWidth: 200 }}>
                    <p style={{ margin: "0 0 10px", fontSize: 15 }}>One permanent QR. Use it at the clinic, on Google Maps, Instagram and WhatsApp.</p>
                    <label htmlFor="cust-link" className="now-label" style={{ display: "block", marginBottom: 6 }}>Customer link</label>
                    <div className="linkrow">
                      <input id="cust-link" className="linkinput" readOnly value={s.customerUrl} onFocus={(e) => e.currentTarget.select()} />
                      <button className="btn small" onClick={copyLink}>{copied ? "Copied" : "Copy"}</button>
                    </div>
                    <div style={{ marginTop: 10 }}>
                      <a className="btn ghost small" href="/api/staff/qr?format=png&download=1">Download PNG</a>
                    </div>
                  </div>
                </div>
              </section>
            </div>

            {/* 4. Queue */}
            <section className="card">
              <h2>Queue</h2>
              <p className="muted" style={{ margin: "4px 0 12px" }}>Patients waiting for consultation, in the order of token number.</p>
              <div className="scroll">
                <table className="tbl">
                  <thead>
                    <tr><th>Token</th><th>Patient</th><th>Patient ID</th><th>Visit</th><th>Waiting since</th><th>Est. consultation</th><th></th></tr>
                  </thead>
                  <tbody>
                    {s.queue.length === 0 && <tr><td colSpan={7} className="muted">Queue is empty.</td></tr>}
                    {s.queue.slice((qPage - 1) * PAGE_SIZE, qPage * PAGE_SIZE).map((r) => (
                      <tr key={r.tokenId} className={r.status}>
                        <td className="num"><b>#{r.tokenNo}</b></td>
                        <td>
                          {r.name}
                          <div className="muted num" style={{ fontSize: 13 }}>{r.phone}{(r.age !== null || r.gender) && <> · {[r.age !== null ? `${r.age} yrs` : null, r.gender].filter(Boolean).join(", ")}</>}</div>
                        </td>
                        <td className="num">{r.patientCode}</td>
                        <td>
                          <select aria-label={`Visit type for token ${r.tokenNo}`} value={r.visitType} disabled={busy} onChange={(e) => act("/api/staff/queue/visit-type", { tokenId: r.tokenId, visitType: e.target.value as VisitType })}>
                            {VISIT_TYPES.map((t) => <option key={t}>{t}</option>)}
                          </select>
                        </td>
                        <td className="num"><b>{formatClock(r.issuedAt)}</b><div className="muted" style={{ fontSize: 13 }}>{formatDuration(Math.max(0, Math.round((clock - r.issuedAt) / 60000)))} ago</div></td>
                        <td className="num">
                          {r.status === "waiting" && r.estAtMs ? <><b>{formatClock(r.estAtMs)}</b><div className="muted" style={{ fontSize: 13 }}>in {formatDuration(r.estInMin ?? 0)}</div></> : <b style={{ color: "var(--bad)" }}>On hold</b>}
                        </td>
                        <td>
                          {r.status === "held" ? (
                            <div className="inline">
                              <button className="btn small" disabled={busy} onClick={() => act("/api/staff/queue/recall", { tokenId: r.tokenId })}>Put back at front</button>
                              <button className="btn danger small" disabled={busy} onClick={() => setConfirm({ kind: "skip", row: r })}>No show</button>
                            </div>
                          ) : (
                            <button className="btn danger small" disabled={busy} onClick={() => setConfirm({ kind: "remove", row: r })}>Remove</button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <Pager page={qPage} total={s.queue.length} onPage={setQPage} label="Queue" />
            </section>

            {/* 5. Consulted patients */}
            <section className="card" aria-labelledby="hist-h">
              <h2 id="hist-h">Consulted patients</h2>
              <div className="histbar">
                <label className="sr-only" htmlFor="hist-range">Show consulted patients for</label>
                <select id="hist-range" value={range} onChange={(e) => setRange(e.target.value as Range)}>
                  <option value="today">Today</option>
                  <option value="7d">Last 7 days</option>
                  <option value="30d">Last 30 days</option>
                  <option value="custom">Pick dates</option>
                </select>
                {range === "custom" && <DateRangePicker from={from} to={to} max={istDate(clock)} onChange={(a, b) => { setFrom(a); setTo(b); }} />}
              </div>
              {histError && <p role="alert" className="err">{histError}</p>}
              <div className="scroll">
                <table className="tbl">
                  <thead>
                    <tr><th>Date</th><th>Time</th><th>Token</th><th>Patient</th><th>Patient ID</th><th>Visit</th><th>Status</th></tr>
                  </thead>
                  <tbody>
                    {consulted && consulted.rows.length === 0 && <tr><td colSpan={7} className="muted">No consultations finished in this period.</td></tr>}
                    {consulted?.rows.slice((hPage - 1) * PAGE_SIZE, hPage * PAGE_SIZE).map((r) => (
                      <tr key={r.tokenId}>
                        <td className="num">{shortDate(r.visitDate)}</td>
                        <td className="num">{formatClock(r.calledAt ?? r.completedAt ?? r.issuedAt)}</td>
                        <td className="num"><b>#{r.tokenNo}</b></td>
                        <td>{r.name}<div className="muted num" style={{ fontSize: 13 }}>{r.phone}{(r.age !== null || r.gender) && <> · {[r.age !== null ? `${r.age} yrs` : null, r.gender].filter(Boolean).join(", ")}</>}</div></td>
                        <td className="num">{r.patientCode}</td>
                        <td>{r.visitType}</td>
                        <td>{r.outcome === "no_show" ? <span className="tag bad">No show</span> : <span className="tag good">Consulted</span>}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {consulted && <Pager page={hPage} total={consulted.rows.length} onPage={setHPage} label="Consulted patients" />}
              {consulted?.truncated && <p className="muted" style={{ margin: "10px 0 0", fontSize: 14 }}>Showing the latest {consulted.rows.length} of {consulted.total}. Pick a shorter period to see the rest.</p>}
            </section>

            {/* 6. Opening times */}
            <section className="card" id="timings">
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 8 }}>
                <h2>Opening times</h2>
                <span className="saved" role="status">{saveNote || (unsaved ? "Unsaved changes" : "")}</span>
              </div>
              <p className="muted" style={{ margin: "4px 0 12px" }}>Set the clinic hours for each day. Fill the second row for a split day. Bookings open and stop on their own using the two settings below. Nothing changes until you press Save changes.</p>
              <div className="winset">
                <label>Bookings open{" "}
                  <select aria-label="Minutes before opening that bookings open" value={leads.open} disabled={busy} onChange={(e) => changeLead("open", Number(e.target.value))}>
                    {LEADS.map((n) => <option key={n} value={n}>{n ? formatDuration(n) : "At opening"}</option>)}
                  </select>{" "}before opening
                </label>
                <label>Bookings stop{" "}
                  <select aria-label="Minutes before closing that bookings stop" value={leads.stop} disabled={busy} onChange={(e) => changeLead("stop", Number(e.target.value))}>
                    {LEADS.map((n) => <option key={n} value={n}>{n ? formatDuration(n) : "At closing"}</option>)}
                  </select>{" "}before closing
                </label>
              </div>

              {[0, 1, 2, 3, 4, 5, 6].map((day) => {
                const rows = draft[day] ?? [{ o: "", c: "" }, { o: "", c: "" }];
                const problem = dayProblem(rows);
                const closed = rows.every((r) => !r.o && !r.c);
                const showSecond = (rows[0].o && rows[0].c) || rows[1].o || rows[1].c;
                return (
                  <div key={day} className={`dayrow${day === today ? " today" : ""}`}>
                    <div className="dayname"><b>{DAY_NAMES[day]}</b>{day === today && <span className="tag">Today</span>}{closed && <span className="tag">Closed</span>}</div>
                    <div className="slots">
                      {(showSecond ? [0, 1] : [0]).map((i) => (
                        <div key={i}>
                          <div className="slot">
                            <input type="time" aria-label={`${DAY_NAMES[day]} opening time ${i + 1}`} value={rows[i].o} onChange={(e) => editDraft(day, i, "o", e.target.value)} />
                            <span className="muted">to</span>
                            <input type="time" aria-label={`${DAY_NAMES[day]} closing time ${i + 1}`} value={rows[i].c} onChange={(e) => editDraft(day, i, "c", e.target.value)} />
                            {(rows[i].o || rows[i].c) && <button className="btn danger small" onClick={() => clearRow(day, i)}>Remove</button>}
                          </div>
                          {bookHours(rows[i]) && <div className="bk">{bookHours(rows[i])}</div>}
                        </div>
                      ))}
                      {problem && <span className="err">{problem}</span>}
                    </div>
                    <div className="dayact"><button className="btn ghost small" onClick={() => copyToAll(day)}>Copy to all days</button></div>
                  </div>
                );
              })}
              <div className="savebar">
                <span className="muted" style={{ fontSize: 14 }}>
                  {hasProblem ? "Fix the times marked in red before saving." : unsaved ? "You have changes that are not saved yet." : "All changes are saved."}
                </span>
                <div className="inline">
                  <button className="btn ghost" disabled={busy || !unsaved} onClick={discardChanges}>Discard</button>
                  <button className="btn" disabled={busy || !unsaved || hasProblem} onClick={saveOpeningTimes}>Save changes</button>
                </div>
              </div>
            </section>
          </div>
        </div>
      </main>

      <dialog ref={dialogRef} onClose={() => setConfirm(null)} aria-labelledby="rm-h">
        {confirm?.kind === "remove" && (
          <>
            <h2 id="rm-h" className="disp">Remove token #{confirm.row.tokenNo}?</h2>
            <p style={{ margin: "0 0 16px" }}>Remove token #{confirm.row.tokenNo} for {confirm.row.name}? This cannot be undone.</p>
            <div className="inline">
              <button className="btn ghost" autoFocus onClick={() => setConfirm(null)}>Cancel</button>
              <button className="btn danger" onClick={async () => { const id = confirm.row.tokenId; setConfirm(null); await act("/api/staff/queue/remove", { tokenId: id }); }}>Remove</button>
            </div>
          </>
        )}
        {confirm?.kind === "skip" && (
          <>
            <h2 id="rm-h" className="disp">Skip token #{confirm.row.tokenNo}?</h2>
            <p style={{ margin: "0 0 16px" }}>
              <b>{confirm.row.name}</b> did not show up. They will leave the queue and be listed under Consulted patients as a <b>no show</b>.
              {serving?.tokenId === confirm.row.tokenId && nextUp ? <> The next patient, <b>#{nextUp.tokenNo} {nextUp.name}</b>, will be called.</> : null}
            </p>
            <div className="inline">
              <button className="btn ghost" autoFocus onClick={() => setConfirm(null)}>Cancel</button>
              <button className="btn danger" onClick={async () => { const id = confirm.row.tokenId; setConfirm(null); await act("/api/staff/queue/skip", { tokenId: id }); }}>Yes, skip</button>
            </div>
          </>
        )}
        {confirm?.kind === "next" && (
          <>
            <h2 id="rm-h" className="disp">{serving ? "Done, call next?" : "Call the first patient?"}</h2>
            <p style={{ margin: "0 0 16px" }}>
              {serving ? <>Mark <b>#{serving.tokenNo} {serving.name}</b> as done{nextUp ? <> and call <b>#{nextUp.tokenNo} {nextUp.name}</b></> : " (no one is waiting after this)"}?</> : nextUp ? <>Start the session by calling <b>#{nextUp.tokenNo} {nextUp.name}</b>?</> : "No one is waiting."}
            </p>
            <div className="inline">
              <button className="btn ghost" autoFocus onClick={() => setConfirm(null)}>Cancel</button>
              <button className="btn" onClick={async () => { const servingId = confirm.servingId; setConfirm(null); await act("/api/staff/queue/next", { servingId }); }}>{serving ? "Yes, done" : "Yes, call"}</button>
            </div>
          </>
        )}
      </dialog>
    </>
  );
}

const istDate = (ms: number) => istParts(ms).date;
const shortDate = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
