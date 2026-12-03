"use client";

import { useState } from "react";
import type { PublicStatus } from "@/lib/server/public-status";
import { formatClock, formatDuration } from "@/lib/time";

export default function TokenCard({ status, onChange, onClose }: { status: PublicStatus; onChange: (s: PublicStatus) => void; onClose: () => void }) {
  const my = status.my!;
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const { stage, ahead } = my;
  const pct = stage === "waiting" || stage === "near" || stage === "almost" ? Math.min(96, Math.max(6, Math.round((1 - ahead / 18) * 100))) : 100;
  const eta = formatClock(my.etaAtMs);

  let head = "";
  let body: React.ReactNode = "";
  if (stage === "waiting") {
    head = `${ahead} ahead of you`;
    body = <>Expected around <b>{eta}</b>. Plan to reach the clinic before your turn.</>;
  } else if (stage === "near") {
    head = `${ahead} ahead of you`;
    body = <>Time to leave for the clinic. Expected around <b>{eta}</b>. Please reach the clinic within {formatDuration(Math.max(5, my.waitMin - 10))}.</>;
  } else if (stage === "almost") {
    head = ahead === 0 ? "You are next" : `${ahead} ahead of you`;
    body = "Please be in the waiting room now. You will be called in a few minutes.";
  } else if (stage === "turn") {
    head = "It is your turn";
    body = "Please go in to see Dr. Lipy Gupta.";
  } else if (stage === "held") {
    head = "Your token is on hold";
    body = "The clinic staff have put your token on hold. Please come to the reception desk and they will place you back in the queue.";
  } else if (stage === "skipped") {
    head = "Your token was skipped";
    body = "We could not find you when your turn came. If you are at the clinic, please speak to the reception.";
  } else {
    head = "Thank you for visiting us.";
    body = "";
  }

  async function leave() {
    setBusy(true);
    setError("");
    try {
      const ref = localStorage.getItem("lg_ref");
      const devNow = new URLSearchParams(location.search).get("devNow");
      const res = await fetch(`/api/leave${devNow ? `?devNow=${encodeURIComponent(devNow)}` : ""}`, { method: "POST", headers: ref ? { "x-token-ref": ref } : {} });
      const data = await res.json();
      if (!res.ok) throw new Error(data.message);
      onChange(data.status);
    } catch (e) {
      setError(e instanceof Error && e.message ? e.message : "Could not leave the queue. Please try again.");
      setBusy(false);
    }
  }

  const canLeave = my.status === "waiting" || my.status === "held";

  return (
    <section className={`card stage-${stage}`} aria-live="polite" aria-label="Your token">
      <h2 className="headline disp">{head}</h2>
      {body && <p style={{ margin: 0 }}>{body}</p>}
      <div className="bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} aria-label="Progress in the queue"><i style={{ width: `${pct}%` }} /></div>
      <div style={{ marginTop: 16, paddingTop: 14, borderTop: "1px solid var(--line)" }}>
        <div className="now-label">Your details</div>
        <div style={{ marginTop: 4 }}><b>{my.name}</b> · <span className="num">{my.phone}</span></div>
      </div>
      {(stage === "done" || stage === "skipped") && <div style={{ marginTop: 14 }}><button className="btn" onClick={onClose}>Close</button></div>}
      {canLeave && (
        <div style={{ marginTop: 14 }}>
          {!confirming ? (
            <button type="button" className="btn danger small" onClick={() => setConfirming(true)}>Leave the queue</button>
          ) : (
            <div role="alertdialog" aria-label="Confirm leaving the queue" className="note">
              <p style={{ margin: 0 }}>Give up token #{my.tokenNo}? You can book again later if tokens are still open.</p>
              <div className="inline" style={{ marginTop: 10 }}>
                <button type="button" className="btn danger" disabled={busy} onClick={leave}>{busy ? "Leaving…" : "Yes, leave"}</button>
                <button type="button" className="btn ghost" onClick={() => setConfirming(false)}>Keep my token</button>
              </div>
            </div>
          )}
          {error && <p role="alert" className="err" style={{ marginTop: 8 }}>{error}</p>}
        </div>
      )}
    </section>
  );
}
