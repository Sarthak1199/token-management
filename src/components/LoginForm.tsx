"use client";

import Image from "next/image";
import { useRouter } from "next/navigation";
import { useState } from "react";

const eye = (open: boolean) => (
  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    {open ? (
      <>
        <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z" />
        <circle cx="12" cy="12" r="3" />
      </>
    ) : (
      <>
        <path d="M17.9 17.9A10.7 10.7 0 0 1 12 19c-6.5 0-10-7-10-7a17.7 17.7 0 0 1 4.1-5.1M9.9 5.2A10 10 0 0 1 12 5c6.5 0 10 7 10 7a17.8 17.8 0 0 1-2.2 3.2M1 1l22 22" />
        <path d="M14.1 14.1a3 3 0 1 1-4.2-4.2" />
      </>
    )}
  </svg>
);

export default function LoginForm({ demo }: { demo: { username: string; password: string } | null }) {
  const router = useRouter();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [show, setShow] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      const res = await fetch("/api/staff/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ username, password }) });
      const d = await res.json();
      if (!res.ok) return setError(d.message ?? "Could not log in.");
      router.replace("/clinic");
      router.refresh();
    } catch {
      setError("Could not reach the server. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="login">
      {/* Replace public/clinic.jpg with a real photo of the clinic; nothing else needs to change. */}
      <Image src="/clinic.jpg" alt="" fill priority sizes="100vw" quality={70} className="login-bg" />
      <div className="login-shade" aria-hidden />

      <main className="login-inner">
        <section className="login-card" aria-labelledby="login-h">
          <Image src="/logo.webp" alt="Dr. Lipy Gupta" width={514} height={141} priority className="login-logo" />
          <p className="login-eyebrow">Token Management</p>
          <h1 id="login-h" className="disp login-title">Reception Login</h1>
          <p className="muted login-sub">Sign in to manage today&apos;s queue.</p>

          <form onSubmit={submit} noValidate>
            <div className="field">
              <label htmlFor="u">Login ID</label>
              <div className="inputwrap">
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden><circle cx="12" cy="8" r="4" /><path d="M4 21a8 8 0 0 1 16 0" /></svg>
                <input id="u" autoComplete="username" autoCapitalize="none" spellCheck={false} placeholder="Your login ID" value={username} onChange={(e) => setUsername(e.target.value)} aria-invalid={!!error} autoFocus />
              </div>
            </div>
            <div className="field">
              <label htmlFor="p">Password</label>
              <div className="inputwrap">
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden><rect x="4" y="11" width="16" height="10" rx="2" /><path d="M8 11V7a4 4 0 0 1 8 0v4" /></svg>
                <input id="p" type={show ? "text" : "password"} autoComplete="current-password" placeholder="Your password" value={password} onChange={(e) => setPassword(e.target.value)} aria-invalid={!!error} aria-describedby={error ? "lerr" : undefined} />
                <button type="button" className="eyebtn" onClick={() => setShow((v) => !v)} aria-label={show ? "Hide password" : "Show password"} aria-pressed={show}>{eye(show)}</button>
              </div>
              <div className="err" id="lerr" role="alert">{error}</div>
            </div>
            <button className="btn wide loginbtn" disabled={busy}>{busy ? "Logging in…" : "Log in"}</button>
          </form>

          {demo && (
            <div className="note" style={{ marginTop: 18, fontSize: 14 }}>
              <b>Demo login (local only)</b><br />
              Login ID: <code>{demo.username}</code><br />
              Password: <code>{demo.password}</code>
              <div style={{ marginTop: 8 }}>
                <button type="button" className="btn ghost small" onClick={() => { setUsername(demo.username); setPassword(demo.password); }}>Fill it in</button>
              </div>
            </div>
          )}
        </section>
        <p className="login-foot">Green Park, New Delhi · Staff only</p>
      </main>
    </div>
  );
}
