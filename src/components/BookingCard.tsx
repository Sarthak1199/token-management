"use client";

import Link from "next/link";
import { useRef, useState } from "react";
import type { PublicStatus } from "@/lib/server/public-status";
import { GENDERS } from "@/lib/domain/types";
import { unlockAlerts } from "@/lib/alerts";
import { formatClock } from "@/lib/time";

type Step = "idle" | "phone" | "details";
const qs = () => {
  const d = new URLSearchParams(location.search).get("devNow");
  return d ? `?devNow=${encodeURIComponent(d)}` : "";
};

async function postBook(body: unknown): Promise<{ ok: true; status: PublicStatus } | { ok: false; message: string; fields?: Record<string, string> }> {
  try {
    const res = await fetch(`/api/book${qs()}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const d = await res.json();
    if (!res.ok) return { ok: false, message: d.message ?? "Something went wrong. Please try again.", fields: d.fields };
    try { localStorage.setItem("lg_ref", d.ref); } catch {}
    return { ok: true, status: d.status };
  } catch {
    return { ok: false, message: "Could not reach the clinic. Please try again." };
  }
}

/** Shown when bookings are open (open or early booking). Closed states are handled by the page. */
export default function BookingCard({ status, onBooked }: { status: PublicStatus; onBooked: (s: PublicStatus, welcome?: string) => void }) {
  const [step, setStep] = useState<Step>("idle");
  const [phone, setPhone] = useState("");
  const [fullName, setFullName] = useState("");
  const [age, setAge] = useState("");
  const [gender, setGender] = useState("");
  const [marketing, setMarketing] = useState(false);
  const [website, setWebsite] = useState(""); // honeypot
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [fields, setFields] = useState<Record<string, string>>({});
  const opened = useRef(0);

  const preopen = status.opensAt !== null && status.serverNow < status.opensAt;

  async function lookup(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    setBusy(true);
    unlockAlerts();
    try {
      const res = await fetch(`/api/lookup${qs()}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ phone }) });
      const d = await res.json();
      if (!res.ok) return setError(d.message ?? "Enter a valid 10-digit mobile number.");
      if (d.returning) {
        // Details already saved: no more questions, just give the token.
        const booked = await postBook({ phone });
        if (booked.ok) return onBooked(booked.status, d.firstName);
        return setError(booked.message);
      }
      setStep("details");
      opened.current = Date.now();
    } catch {
      setError("Could not reach the clinic. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    setFields({});
    setBusy(true);
    unlockAlerts();
    const r = await postBook({
      phone,
      fullName,
      age,
      gender,
      marketingConsent: marketing,
      website,
      elapsedMs: opened.current ? Date.now() - opened.current : undefined,
    });
    setBusy(false);
    if (r.ok) return onBooked(r.status);
    setFields(r.fields ?? {});
    setError(r.message);
  }

  if (step === "idle") {
    return (
      <section className="card" aria-label="Get a token">
        <h2>{preopen ? "Book your token" : "Take a token"}</h2>
        <p className="muted" style={{ margin: "6px 0 14px" }}>
          {preopen && status.opensAt ? `Bookings are open. The clinic opens at ${formatClock(status.opensAt)}, so please plan to arrive around then.` : "You can take your token from anywhere."}
          {status.bookingStopsAt ? <> Bookings stop at <b>{formatClock(status.bookingStopsAt)}</b> today.</> : null}
        </p>
        <button className="btn" onClick={() => setStep("phone")}>Get my token</button>
      </section>
    );
  }

  if (step === "phone") {
    return (
      <section className="card" aria-label="Get a token">
        <h2>Get your token</h2>
        <p className="muted" style={{ margin: "6px 0 16px" }}>You will get your token number as soon as you continue. You can book from anywhere.</p>
        <form onSubmit={lookup} noValidate>
          <div className="field">
            <label htmlFor="phone">Mobile number</label>
            <input id="phone" inputMode="numeric" autoComplete="tel" placeholder="10-digit mobile number" value={phone} onChange={(e) => setPhone(e.target.value)} aria-invalid={!!error} aria-describedby={error ? "perr" : undefined} autoFocus />
            <div className="err" id="perr" role="alert">{error}</div>
          </div>
          <div className="inline">
            <button className="btn" disabled={busy}>{busy ? "Checking…" : "Continue"}</button>
            <button type="button" className="btn ghost" onClick={() => { setStep("idle"); setError(""); }}>Cancel</button>
          </div>
        </form>
      </section>
    );
  }

  return (
    <section className="card" aria-label="Get a token">
      <form onSubmit={submit} noValidate>
        <h2>Your details</h2>
        <p className="muted" style={{ margin: "6px 0 14px" }}>Mobile number: {phone}. You only need to do this once.</p>
        <div className="field">
          <label htmlFor="name">Full name</label>
          <input id="name" autoComplete="name" placeholder="Your name" value={fullName} onChange={(e) => setFullName(e.target.value)} aria-invalid={!!fields.fullName} aria-describedby={fields.fullName ? "nerr" : undefined} autoFocus />
          {fields.fullName && <div className="err" id="nerr">{fields.fullName}</div>}
        </div>
        <div className="field">
          <label htmlFor="age">Age <span className="muted" style={{ fontWeight: 400 }}>(optional)</span></label>
          <input id="age" inputMode="numeric" style={{ maxWidth: 140 }} value={age} onChange={(e) => setAge(e.target.value.replace(/\D/g, "").slice(0, 3))} aria-invalid={!!fields.age} aria-describedby={fields.age ? "aerr" : undefined} />
          {fields.age && <div className="err" id="aerr">{fields.age}</div>}
        </div>
        <fieldset className="field" style={{ border: 0, padding: 0, margin: "0 0 14px" }}>
          <legend>Gender <span className="muted" style={{ fontWeight: 400 }}>(optional)</span></legend>
          <div className="chips" style={{ marginTop: 6 }}>
            {GENDERS.map((g) => (
              <label key={g} className={`chipopt${gender === g ? " on" : ""}`}>
                <input type="radio" name="gender" value={g} checked={gender === g} onChange={() => setGender(g)} onClick={() => gender === g && setGender("")} className="sr-only" />
                {g}
              </label>
            ))}
          </div>
          {fields.gender && <div className="err">{fields.gender}</div>}
        </fieldset>

        {/* Honeypot: hidden from people and screen readers */}
        <div aria-hidden style={{ position: "absolute", left: -9999, width: 0, height: 0, overflow: "hidden" }}>
          <label>Website<input tabIndex={-1} autoComplete="off" value={website} onChange={(e) => setWebsite(e.target.value)} /></label>
        </div>

        <label htmlFor="marketing" className="check">
          <input id="marketing" type="checkbox" checked={marketing} onChange={(e) => setMarketing(e.target.checked)} />
          <span>Send me clinic offers and updates. <span className="muted">(optional)</span></span>
        </label>

        {error && <p role="alert" className="err" style={{ margin: "0 0 10px" }}>{error}</p>}
        <div className="inline">
          <button className="btn" disabled={busy}>{busy ? "Getting your token…" : "Get my token"}</button>
          <button type="button" className="btn ghost" onClick={() => { setStep("idle"); setError(""); }}>Cancel</button>
        </div>
        <p className="muted" style={{ fontSize: 13, margin: "12px 0 0" }}>
          We save your name, age, gender and number to run the queue and contact you about your visit. <Link href="/privacy">Privacy</Link>
        </p>
      </form>
    </section>
  );
}

/** Someone who already booked, on a new device, after tokens closed. The same phone returns the same token. */
export function RecoverForm({ onBooked }: { onBooked: (s: PublicStatus) => void }) {
  const [phone, setPhone] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function go(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      const res = await fetch(`/api/book${qs()}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ phone }) });
      const d = await res.json();
      if (!res.ok) {
        setError(["invalid", "bookings_stopped", "paused"].includes(d.code) ? "We could not find a token for this number today." : (d.message ?? "Enter a valid 10-digit mobile number."));
        return;
      }
      try { localStorage.setItem("lg_ref", d.ref); } catch {}
      onBooked(d.status);
    } catch {
      setError("Could not reach the clinic. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={go} noValidate>
      <h3>Already have a token?</h3>
      <div className="field" style={{ marginTop: 8 }}>
        <label htmlFor="rphone">Enter your mobile number to see it</label>
        <div className="inline" style={{ flexWrap: "nowrap" }}>
          <input id="rphone" inputMode="numeric" autoComplete="tel" placeholder="10-digit mobile number" value={phone} onChange={(e) => setPhone(e.target.value)} />
          <button className="btn" disabled={busy}>Show</button>
        </div>
        {error && <div className="err" role="alert">{error}</div>}
      </div>
    </form>
  );
}
