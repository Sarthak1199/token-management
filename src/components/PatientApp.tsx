"use client";

import Image from "next/image";
import { useCallback, useEffect, useRef, useState } from "react";
import type { PublicStatus } from "@/lib/server/public-status";
import type { BookingState, Stage } from "@/lib/domain/types";
import { ALERT_TEXT, fireAlert, holdScreenAwake } from "@/lib/alerts";
import { DAY_NAMES, formatClock, formatDuration, istParts } from "@/lib/time";
import BookingCard from "./BookingCard";
import { Footer, HowItWorks, Timings } from "./StaticSections";
import TokenCard from "./TokenCard";
import { whenLabel } from "./format";

const REF_KEY = "lg_ref";
/** Loud, like the "Please note" box: people must not miss that the doctor is not taking patients. */
function PausedNotice() {
  return (
    <div className="notice big" role="alert">
      <span className="notice-icon" aria-hidden>!</span>
      <div>
        <p><b>{PAUSED_HEAD}</b></p>
        <p style={{ marginTop: 6 }}>{PAUSED_BODY}</p>
      </div>
    </div>
  );
}

const PAUSED_HEAD = "The doctor is not seeing more patients currently.";
const PAUSED_BODY = (
  <>Please reach out to the reception or call <a href="tel:+919811728073">9811728073</a> for more details.</>
);
const POLL_MS = 5000;

type Toast = { id: number; text: string; kind: string };

const PILL: Record<BookingState, { cls: string; text: string }> = {
  open: { cls: "s-open", text: "Tokens open" },
  early_booking: { cls: "s-open", text: "Tokens open" },
  bookings_stopped: { cls: "s-closed", text: "Tokens closed" },
  before_window: { cls: "s-closed", text: "Tokens closed" },
  day_closed: { cls: "s-closed", text: "Tokens closed" },
  paused: { cls: "s-paused", text: "Token system off" },
};

export default function PatientApp({ initial }: { initial: PublicStatus }) {
  const [status, setStatus] = useState(initial);
  const [offline, setOffline] = useState(false);
  const [clock, setClock] = useState(initial.serverNow);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [dismissed, setDismissed] = useState<string | null>(null);
  const received = useRef({ server: initial.serverNow, local: 0 });
  const lastStage = useRef<Stage | null>(initial.my?.stage ?? null);

  const toast = useCallback((text: string, kind = "") => {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t, { id, text, kind }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 6500);
  }, []);

  const apply = useCallback((s: PublicStatus, opts: { booked?: boolean; welcome?: string } = {}) => {
    received.current = { server: s.serverNow, local: Date.now() };
    setStatus(s);
    setClock(s.serverNow);
    setOffline(false);
    try {
      if (s.my) localStorage.setItem(REF_KEY, s.my.ref);
      else localStorage.removeItem(REF_KEY);
    } catch {}
    if (opts.booked && s.my) {
      lastStage.current = s.my.stage;
      // The token is shown at the top of the page, so bring it into view.
      window.scrollTo({ top: 0, behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
      toast(opts.welcome ? `Welcome back, ${opts.welcome}. Your token is #${s.my.tokenNo}.` : `Your token is #${s.my.tokenNo}.`);
    }
  }, [toast]);

  // Poll the server. Pauses while the tab is hidden. Realtime replaces this in phase 5.
  const refresh = useCallback(async () => {
    try {
      const devNow = new URLSearchParams(location.search).get("devNow");
      const ref = localStorage.getItem(REF_KEY);
      const res = await fetch(`/api/status${devNow ? `?devNow=${encodeURIComponent(devNow)}` : ""}`, {
        cache: "no-store",
        headers: ref ? { "x-token-ref": ref } : {},
      });
      if (!res.ok) throw new Error(String(res.status));
      apply(await res.json());
    } catch {
      setOffline(true);
    }
  }, [apply]);

  useEffect(() => {
    received.current.local = Date.now();
    try {
      if (!initial.my && localStorage.getItem(REF_KEY)) void refresh();
      else if (initial.my) localStorage.setItem(REF_KEY, initial.my.ref);
    } catch {}
    const poll = setInterval(() => document.visibilityState === "visible" && void refresh(), POLL_MS);
    const onVisible = () => document.visibilityState === "visible" && void refresh();
    document.addEventListener("visibilitychange", onVisible);
    const tick = setInterval(() => setClock(received.current.server + (Date.now() - received.current.local)), 15_000);
    return () => {
      clearInterval(poll);
      clearInterval(tick);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [initial.my, refresh]);

  // Alerts fire when the stage changes. No toggle for the patient.
  const stage = status.my?.stage ?? null;
  useEffect(() => {
    if (stage && lastStage.current && stage !== lastStage.current && status.my) {
      fireAlert(stage, status.my.tokenNo);
      const t = ALERT_TEXT[stage];
      if (t) toast(`${t.title}. ${t.body}`, stage);
    }
    lastStage.current = stage;
    void holdScreenAwake(!!stage && stage !== "done" && stage !== "skipped");
  }, [stage, status.my, toast]);

  const s = status;
  // A finished visit that the patient closed no longer counts as "my token", so they can book again.
  const m = s.my && s.my.ref === dismissed ? null : s.my;
  const now = s.serverNow;
  const pill = PILL[s.state];
  const dayShut = !s.active;
  const preopen = !dayShut && s.opensAt !== null && now < s.opensAt;
  const accepting = s.canBook;
  const nextBook = whenWords(s.nextBookingAt, now); // "today at 3:00 pm", "tomorrow at 11:00 am", "Monday at 11:00 am"
  const nextOpen = whenWords(s.nextOpensAt, now);

  const clockText = `Clinic time ${formatClock(clock)} · live`;

  let hero: React.ReactNode;
  if (dayShut) {
    const off = s.state === "paused";
    const beforeWindow = s.state === "before_window";
    const closedToday = s.state === "day_closed";
    const heading = off
      ? PAUSED_HEAD
      : beforeWindow
        ? `Bookings open at ${formatClock(s.bookingOpensAt ?? s.nextBookingAt ?? now)}`
        : s.timings.find((t) => t.day === istParts(now).dow)?.rows.length ? "Closed for today" : "Closed today";
    hero = (
      <section className="card hero" aria-label="Clinic status">
        <div className="hero-top"><span className={`pill ${pill.cls}`} role="status">{pill.text}</span></div>
        <div className="hero-body">
          {off ? <PausedNotice /> : <h2 className="disp" style={{ fontSize: 30, marginBottom: 6 }}>{heading}</h2>}
          <p className="muted" style={{ margin: 0 }}>
            {off ? null : beforeWindow
              ? `The clinic opens ${nextOpen}. You can book your token from home once bookings open.`
              : closedToday && nextOpen ? `The clinic opens ${nextOpen}.${nextBook ? ` Tokens open ${nextBook}.` : ""}` : ""}
          </p>
        </div>
      </section>
    );
  } else if (!m && !accepting && s.nowServing !== null) {
    const off = s.state === "paused";
    hero = (
      <section className="card hero" aria-label="Live token status">
        <div className="hero-top"><span className={`pill ${pill.cls}`} role="status">{pill.text}</span><span className="muted num">{clockText}</span></div>
        <div className="board single"><div><div className="now-label">Now serving</div><div className="bignum">#{s.nowServing}</div></div></div>
        <div className="closedmsg">
          {off ? <PausedNotice /> : <><b>Tokens for this session are closed.</b>{nextOpen ? ` The clinic opens again ${nextOpen}${nextBook ? `, and tokens open ${nextBook}` : ""}.` : ""}</>}
        </div>
      </section>
    );
  } else {
    const ahead = m?.ahead ?? 0;
    let yourTxt = "—";
    let yourSub = accepting ? "You do not have a token yet" : "Not available right now";
    if (m) {
      yourTxt = `#${m.tokenNo}`;
      yourSub = m.stage === "turn" ? "It is your turn" : m.stage === "done" ? "Visit complete" : m.stage === "skipped" ? "Token skipped, see reception" : ahead === 0 ? "You are next" : `${ahead} ahead of you`;
    }
    let waitVal: string;
    let waitSub = "";
    if (m) {
      if (m.stage === "turn") waitVal = "Now";
      else if (m.stage === "done" || m.stage === "skipped") waitVal = "—";
      else {
        waitVal = formatDuration(m.waitMin);
        waitSub = `around ${formatClock(m.etaAtMs)}`;
      }
    } else if (!accepting || s.newWaitMin === null) {
      waitVal = "Not available";
    } else {
      waitVal = s.newWaitMin === 0 ? "No wait" : formatDuration(s.newWaitMin);
      waitSub = preopen ? "if you book now" : "if you take a token now";
    }
    const tLabel = preopen ? "Clinic opens" : "Clinic closes";
    const tVal = preopen ? formatClock(s.opensAt!) : s.closesAt ? formatClock(s.closesAt) : "—";
    const servingTxt = s.nowServing !== null ? `#${s.nowServing}` : preopen ? "Not started" : "None";
    hero = (
      <section className="card hero" aria-label="Live token status">
        <div className="hero-top"><span className={`pill ${pill.cls}`} role="status">{pill.text}</span><span className="muted num">{clockText}</span></div>
        <div className="board">
          <div>
            <div className="now-label">Now serving</div>
            <div className={`bignum${s.nowServing === null ? " small" : ""}`}>{servingTxt}</div>
            <div className="sub">{preopen && s.nowServing === null && s.opensAt ? `Clinic opens at ${formatClock(s.opensAt)}` : s.nowServing === null ? "Waiting for the next patient" : "Current patient in the room"}</div>
          </div>
          <div className={`yt${m ? ` stage-${m.stage}` : accepting ? " stage-get" : ""}`} aria-live="polite" onClick={!m && accepting ? () => document.getElementById("get-token")?.scrollIntoView({ behavior: "smooth", block: "center" }) : undefined} style={!m && accepting ? { cursor: "pointer" } : undefined}>
            <div className="now-label">Your token</div>
            <div className={`bignum${m ? "" : accepting ? " small" : " none"}`}>{!m && accepting ? "Get your token below ↓" : yourTxt}</div>
            <div className="sub">{yourSub}</div>
          </div>
        </div>
        <dl className="facts2">
          <div><dt>Approx. wait</dt><dd>{waitVal}{waitSub && <small>{waitSub}</small>}</dd></div>
          <div><dt>{tLabel}</dt><dd>{tVal}</dd></div>
        </dl>
      </section>
    );
  }

  const showAction = !m && accepting;

  return (
    <>
      <div id="toast" aria-live="assertive">
        {toasts.map((t) => <div key={t.id} className={`toast ${t.kind}`}>{t.text}</div>)}
      </div>
      <a href="#main" className="sr-only">Skip to token</a>
      <header className="nav">
        <div className="wrap">
          <Image src="/logo.webp" alt="Dr. Lipy Gupta. Dermatology, Lasers, Anti-ageing, Body Contouring" width={514} height={141} priority className="logo" />
        </div>
      </header>

      <main id="main">
        <div className="wrap">
          <div className="narrow">
            {offline && <p role="alert" className="note warn">Connection lost. Trying again…</p>}
            <h2 className="qtitle disp">Today&apos;s queue</h2>
            {hero}
            {m && !dayShut && <TokenCard status={s} onChange={apply} onClose={() => setDismissed(s.my!.ref)} />}
            {showAction && <div id="get-token"><BookingCard status={s} onBooked={(x, welcome) => apply(x, { booked: true, welcome })} /></div>}
            {!m && !dayShut && !accepting && s.nowServing === null && (
              <section className="card">
                {s.state === "paused" ? <PausedNotice /> : <h2>Tokens are closed for this session</h2>}
                <p style={{ margin: "6px 0 0" }} className="muted">
                  {s.state === "paused" ? null : `Please do not travel to the clinic for a token now.${nextBook ? ` Tokens open ${nextBook}.` : ""}${nextOpen ? ` The clinic opens ${nextOpen}.` : ""}`}
                </p>
              </section>
            )}
            <Timings status={s} now={now} />
            <HowItWorks />
          </div>
        </div>
      </main>
      <Footer />
    </>
  );
}

/** "today at 3:00 pm", "tomorrow at 11:00 am" or "Monday at 11:00 am". */
function whenWords(ms: number | null, now: number): string {
  if (!ms) return "";
  const label = whenLabel(ms, now);
  const time = formatClock(ms);
  if (label === time) return `today at ${time}`;
  if (label.startsWith("Tomorrow")) return `tomorrow at ${time}`;
  const day = label.slice(0, label.length - time.length).trim();
  const full = DAY_NAMES.find((d) => d.startsWith(day)) ?? day;
  return `${full} at ${time}`;
}
