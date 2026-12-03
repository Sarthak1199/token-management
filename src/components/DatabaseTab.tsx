"use client";

import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import DateRangePicker from "./DateRangePicker";
import Pager, { PAGE_SIZE } from "./Pager";
import { summarizePatients, summarizeVisits, minutesBetween } from "@/lib/analytics";
import { toCsv } from "@/lib/csv";
import { VISIT_TYPES } from "@/lib/domain/types";
import type { PatientRow, RecordsResult, VisitRow } from "@/lib/server/records";
import { formatClock, istParts } from "@/lib/time";

type View = "visits" | "patients";
type Range = "today" | "7d" | "30d" | "custom";

const STATUS_LABEL: Record<string, string> = { waiting: "Waiting", serving: "In consultation", done: "Consulted", skipped: "Skipped" };
const shortDate = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
const hourLabel = (h: number) => `${((h + 11) % 12) + 1} ${h < 12 ? "AM" : "PM"}`;
const split = (m: Record<string, number>) => Object.entries(m).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${v}`).join(" · ") || "—";

export default function DatabaseTab({ today, refreshKey }: { today: string; refreshKey: number }) {
  const router = useRouter();
  const [view, setView] = useState<View>("visits");
  const [range, setRange] = useState<Range>("today");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [data, setData] = useState<RecordsResult<VisitRow> | RecordsResult<PatientRow> | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState("all");
  const [type, setType] = useState("all");
  const [page, setPage] = useState(1);

  useEffect(() => {
    if (range === "custom" && (!from || !to)) return;
    let cancelled = false;
    setLoading(true);
    (async () => {
      const qs = new URLSearchParams({ view, range, ...(range === "custom" ? { from, to } : {}) });
      const dn = new URLSearchParams(location.search).get("devNow");
      if (dn) qs.set("devNow", dn);
      try {
        const res = await fetch(`/api/staff/records?${qs}`, { cache: "no-store" });
        if (res.status === 401) return router.replace("/clinic/login");
        const d = await res.json();
        if (cancelled) return;
        if (!res.ok) return setError(d.message ?? "Could not load the records.");
        setError("");
        setData(d.records);
      } catch {
        if (!cancelled) setError("Could not reach the server.");
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [view, range, from, to, refreshKey, router]);

  useEffect(() => setPage(1), [view, range, from, to, search, status, type]);

  const isVisits = data?.view === "visits" && view === "visits";
  const isPatients = data?.view === "patients" && view === "patients";

  const q = search.trim().toLowerCase();
  const visits = useMemo(() => {
    if (!isVisits) return [];
    return (data!.rows as VisitRow[]).filter(
      (r) => (status === "all" || r.status === status) && (type === "all" || r.visitType === type) && (!q || `${r.name} ${r.phone} ${r.patientCode} ${r.tokenNo}`.toLowerCase().includes(q)),
    );
  }, [data, isVisits, q, status, type]);
  const patients = useMemo(() => {
    if (!isPatients) return [];
    return (data!.rows as PatientRow[]).filter((r) => !q || `${r.name} ${r.phone} ${r.patientCode}`.toLowerCase().includes(q));
  }, [data, isPatients, q]);

  const vs = useMemo(() => summarizeVisits(visits), [visits]);
  const ps = useMemo(() => summarizePatients(patients), [patients]);
  const maxDay = Math.max(1, ...vs.perDay.map((d) => d.count));
  const filtered = isVisits ? visits : patients;

  function download() {
    const day = (ms: number | null) => (ms === null ? "" : istParts(ms).date);
    const clock = (ms: number | null) => (ms === null ? "" : formatClock(ms));
    const csv = isVisits
      ? toCsv(
          ["Date", "Token", "Patient", "Phone", "Patient ID", "Age", "Gender", "Visit type", "Status", "New or returning", "Booked at", "Called at", "Finished at", "Waited (min)", "Consultation (min)", "Marketing consent"],
          visits.map((r) => [r.visitDate, r.tokenNo, r.name, r.phone, r.patientCode, r.age, r.gender, r.visitType, STATUS_LABEL[r.status], r.returning ? "Returning" : "New", clock(r.issuedAt), clock(r.calledAt), clock(r.completedAt), minutesBetween(r.issuedAt, r.calledAt), r.status === "done" ? minutesBetween(r.calledAt, r.completedAt) : null, r.marketingConsent ? "Yes" : "No"]),
        )
      : toCsv(
          ["Patient", "Phone", "Patient ID", "Age", "Gender", "Registered on", "Visits", "Last visit", "Marketing consent"],
          patients.map((r) => [r.name, r.phone, r.patientCode, r.age, r.gender, day(r.registeredAt), r.visits, r.lastVisitDate, r.marketingConsent ? "Yes" : "No"]),
        );
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `${view}-${data?.from}-to-${data?.to}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  const page0 = filtered.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);

  return (
    <section className="card" aria-labelledby="db-h">
      <h2 id="db-h">Database</h2>
      <p className="muted" style={{ margin: "4px 0 0" }}>A read-only view of everything stored for the clinic. Nothing here can be changed.</p>

      <div className="histbar">
        <div className="seg" role="tablist" aria-label="What to show">
          <button role="tab" aria-selected={view === "visits"} className={view === "visits" ? "on" : ""} onClick={() => setView("visits")}>Visits</button>
          <button role="tab" aria-selected={view === "patients"} className={view === "patients" ? "on" : ""} onClick={() => setView("patients")}>Patients</button>
        </div>
        <label className="sr-only" htmlFor="db-range">{view === "visits" ? "Show visits for" : "Show patients registered"}</label>
        <select id="db-range" value={range} onChange={(e) => setRange(e.target.value as Range)}>
          <option value="today">Today</option>
          <option value="7d">Last 7 days</option>
          <option value="30d">Last 30 days</option>
          <option value="custom">Pick dates</option>
        </select>
        {range === "custom" && <DateRangePicker from={from} to={to} max={today} onChange={(a, b) => { setFrom(a); setTo(b); }} />}
      </div>
      <div className="histbar" style={{ marginTop: 0 }}>
        <input type="search" className="dbsearch" placeholder="Search name, phone or patient ID" aria-label="Search" value={search} onChange={(e) => setSearch(e.target.value)} />
        {view === "visits" && (
          <>
            <select aria-label="Status" value={status} onChange={(e) => setStatus(e.target.value)}>
              <option value="all">All statuses</option>
              {Object.entries(STATUS_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
            <select aria-label="Visit type" value={type} onChange={(e) => setType(e.target.value)}>
              <option value="all">All visit types</option>
              {VISIT_TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
            </select>
          </>
        )}
        <button className="btn ghost small" disabled={!filtered.length} onClick={download}>Download CSV</button>
      </div>

      {error && <p role="alert" className="err">{error}</p>}
      {loading && !data && <p className="muted">Loading…</p>}

      {isVisits && (
        <>
          <div className="sumstrip dbstrip" aria-label="Summary of these visits">
            <div><span>Visits</span><b>{vs.total}</b></div>
            <div><span>Consulted</span><b>{vs.consulted}</b></div>
            <div><span>Skipped</span><b>{vs.skipped}</b></div>
            <div><span>In queue now</span><b>{vs.inQueue}</b></div>
            <div><span>Different patients</span><b>{vs.patients}</b></div>
            <div><span>New / returning</span><b>{vs.newPatients} / {vs.returningPatients}</b></div>
            <div><span>Avg wait</span><b>{vs.avgWaitMin === null ? "—" : `${vs.avgWaitMin} min`}</b></div>
            <div><span>Avg consultation</span><b>{vs.avgConsultMin === null ? "—" : `${vs.avgConsultMin} min`}</b></div>
          </div>
          <p className="muted dbsplit">By visit type: {split(vs.byVisitType)}<br />By gender: {split(vs.byGender)}{vs.busiestHour && <><br />Busiest booking hour: {hourLabel(vs.busiestHour.hour)} ({vs.busiestHour.count} tokens)</>}</p>
          {vs.perDay.length > 1 && (
            <div className="bars" role="img" aria-label={`Visits per day: ${vs.perDay.map((d) => `${d.date} ${d.count}`).join(", ")}`}>
              {vs.perDay.map((d) => (
                <div key={d.date} className="bar" title={`${shortDate(d.date)}: ${d.count}`}>
                  <i style={{ height: `${Math.max(4, (d.count / maxDay) * 100)}%` }} />
                  <span>{d.date.slice(8)}</span>
                </div>
              ))}
            </div>
          )}
          <div className="scroll">
            <table className="tbl">
              <thead><tr><th>Date</th><th>Token</th><th>Patient</th><th>Patient ID</th><th>Visit</th><th>Status</th><th>Booked</th><th>Called</th><th>Finished</th><th>Patient</th></tr></thead>
              <tbody>
                {!filtered.length && <tr><td colSpan={10} className="muted">No visits match.</td></tr>}
                {(page0 as VisitRow[]).map((r) => (
                  <tr key={r.tokenId}>
                    <td className="num">{shortDate(r.visitDate)}</td>
                    <td className="num"><b>#{r.tokenNo}</b></td>
                    <td>{r.name}<div className="muted num" style={{ fontSize: 13 }}>{r.phone}{(r.age !== null || r.gender) && <> · {[r.age !== null ? `${r.age} yrs` : null, r.gender].filter(Boolean).join(", ")}</>}</div></td>
                    <td className="num">{r.patientCode}</td>
                    <td>{r.visitType}</td>
                    <td>{r.status === "done" ? <span className="tag good">Consulted</span> : r.status === "skipped" ? <span className="tag bad">Skipped</span> : <span className="tag">{STATUS_LABEL[r.status]}</span>}</td>
                    <td className="num">{formatClock(r.issuedAt)}</td>
                    <td className="num">{r.calledAt ? formatClock(r.calledAt) : "—"}</td>
                    <td className="num">{r.completedAt ? formatClock(r.completedAt) : "—"}</td>
                    <td>{r.returning ? "Returning" : "New"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}

      {isPatients && (
        <>
          <div className="sumstrip dbstrip" aria-label="Summary of these patients">
            <div><span>Patients registered</span><b>{ps.total}</b></div>
            <div><span>Came 2+ times</span><b>{ps.returning}</b></div>
            <div><span>Never visited</span><b>{ps.neverVisited}</b></div>
            <div><span>Marketing consent</span><b>{ps.withMarketingConsent}</b></div>
            <div><span>Average age</span><b>{ps.avgAge ?? "—"}</b></div>
          </div>
          <p className="muted dbsplit">By gender: {split(ps.byGender)}</p>
          <div className="scroll">
            <table className="tbl">
              <thead><tr><th>Patient</th><th>Patient ID</th><th>Registered</th><th>Visits</th><th>Last visit</th><th>Marketing consent</th></tr></thead>
              <tbody>
                {!filtered.length && <tr><td colSpan={6} className="muted">No patients match.</td></tr>}
                {(page0 as PatientRow[]).map((r) => (
                  <tr key={r.patientId}>
                    <td>{r.name}<div className="muted num" style={{ fontSize: 13 }}>{r.phone}{(r.age !== null || r.gender) && <> · {[r.age !== null ? `${r.age} yrs` : null, r.gender].filter(Boolean).join(", ")}</>}</div></td>
                    <td className="num">{r.patientCode}</td>
                    <td className="num">{shortDate(istParts(r.registeredAt).date)}</td>
                    <td className="num">{r.visits}</td>
                    <td className="num">{r.lastVisitDate ? shortDate(r.lastVisitDate) : "—"}</td>
                    <td>{r.marketingConsent ? "Yes" : "No"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}

      {data && <Pager page={page} total={filtered.length} onPage={setPage} label="Records" />}
      {data?.truncated && <p className="muted" style={{ margin: "10px 0 0", fontSize: 14 }}>Showing the latest {data.rows.length} of {data.total}. Pick a shorter period to see the rest.</p>}
    </section>
  );
}
