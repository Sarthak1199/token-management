// Load test: a busy clinic session against a running server. No dependencies.
//
//   BASE=http://localhost:3300 STAFF_USER=... STAFF_PASS=... node scripts/loadtest.mjs
//
// Simulated at the same time:
//   - PATIENTS people arriving over RAMP seconds: check phone, book, then refresh their page every 5 s
//     (10% change their mind and leave the queue)
//   - a SPIKE of simultaneous bookings (everyone scanning the QR when the doors open)
//   - TWO reception devices polling every 3 s and working the queue (call next, hold, put back,
//     skip, remove, visit type) with the "stale press" guard, so they sometimes collide on purpose
//   - an attacker sending junk and guessing the staff password
// Each patient comes from a different "address" (x-real-ip), like real phones; reception shares one.
// Afterwards it prints latency percentiles and error counts. Set PSQL="docker exec ... psql ..." to
// also check the database for corruption (duplicate numbers, two patients served at once, ...).

import { execSync } from "node:child_process";

const BASE = process.env.BASE ?? "http://localhost:3300";
const PATIENTS = Number(process.env.PATIENTS ?? 80);
const RAMP = Number(process.env.RAMP ?? 20); // seconds over which patients arrive
const DURATION = Number(process.env.DURATION ?? 70); // seconds the whole session lasts
const SPIKE = Number(process.env.SPIKE ?? 300);
const SPIKE_AT = Number(process.env.SPIKE_AT ?? 25); // seconds in
const STAFF_USER = process.env.STAFF_USER ?? "lipy.reception";
const STAFF_PASS = process.env.STAFF_PASS ?? "LipyDesk@2026";
const SERVER_PID = process.env.SERVER_PID;
const PSQL = process.env.PSQL; // e.g. docker exec -i token-desk-test-db psql -U postgres -d tokens -At

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rnd = (a, b) => a + Math.random() * (b - a);
const t0 = Date.now();
const elapsed = () => (Date.now() - t0) / 1000;
const stopAt = () => elapsed() >= DURATION;

// ---------- measuring ----------
const lat = new Map(); // label -> number[]
const codes = new Map(); // label -> Map(status -> count)
const problems = [];
function record(label, ms, status) {
  if (!lat.has(label)) lat.set(label, []);
  lat.get(label).push(ms);
  if (!codes.has(label)) codes.set(label, new Map());
  const m = codes.get(label);
  m.set(status, (m.get(status) ?? 0) + 1);
}
async function call(label, path, { method = "GET", body, ip, cookie, headers = {}, raw } = {}) {
  const started = performance.now();
  try {
    const res = await fetch(BASE + path, {
      method,
      headers: { ...(body !== undefined || raw !== undefined ? { "content-type": "application/json" } : {}), ...(ip ? { "x-real-ip": ip } : {}), ...(cookie ? { cookie } : {}), ...headers },
      body: raw ?? (body !== undefined ? JSON.stringify(body) : undefined),
    });
    const text = await res.text();
    record(label, performance.now() - started, res.status);
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {}
    return { status: res.status, json, headers: res.headers };
  } catch (e) {
    record(label, performance.now() - started, "network-error");
    problems.push(`${label}: ${e.cause?.code ?? e.message}`);
    return { status: 0, json: null, headers: new Headers() };
  }
}

// ---------- the clinic's day: open all hours so the test works at any time ----------
let staffCookie = "";
async function staffLogin() {
  const res = await call("staff login", "/api/staff/login", { method: "POST", body: { username: STAFF_USER, password: STAFF_PASS }, ip: "10.99.0.1" });
  if (res.status !== 200) throw new Error(`staff login failed (${res.status}). Set STAFF_USER and STAFF_PASS.`);
  staffCookie = (res.headers.get("set-cookie") ?? "").split(";")[0];
}
const staff = (label, path, o = {}) => call(label, path, { ...o, cookie: staffCookie, ip: o.ip ?? "10.99.0.1" });

async function openTheDoors() {
  const days = [0, 1, 2, 3, 4, 5, 6].map((day) => ({ day, rows: [{ opens: "00:00", closes: "23:59" }] }));
  await staff("setup", "/api/staff/settings", { method: "PUT", body: { bookingOpenLeadMin: 0, bookingStopLeadMin: 0 } });
  await staff("setup", "/api/staff/schedule", { method: "PUT", body: { days } });
}

// ---------- patients ----------
const booked = new Map(); // phone -> { ref, tokenNo }
let attempts = 0;
let successes = 0;
const phoneOf = (i) => `9${String(700000000 + i).padStart(9, "0")}`;
const ipOf = (i) => `172.16.${Math.floor(i / 250) % 250}.${(i % 250) + 1}`;

async function bookOne(i, tag = "book") {
  const phone = phoneOf(i);
  attempts++;
  const look = await call("lookup", "/api/lookup", { method: "POST", body: { phone }, ip: ipOf(i) });
  const res = await call(tag, "/api/book", { method: "POST", ip: ipOf(i), body: look.json?.returning ? { phone } : { phone, fullName: `Load Patient ${i}`, age: 20 + (i % 60), gender: ["Female", "Male", "Other"][i % 3], marketingConsent: i % 4 === 0, elapsedMs: 4000 } });
  if (res.status === 200) {
    successes++;
    booked.set(phone, { ref: res.json.ref, tokenNo: res.json.status.my.tokenNo, ip: ipOf(i) });
    return true;
  }
  if (res.status !== 429 && res.status !== 409) problems.push(`book ${i}: unexpected ${res.status} ${JSON.stringify(res.json)?.slice(0, 120)}`);
  return false;
}

async function patient(i) {
  await sleep(rnd(0, RAMP) * 1000);
  if (!(await bookOne(i))) return;
  const me = booked.get(phoneOf(i));
  const leaves = i % 10 === 0 ? rnd(15, 40) : Infinity;
  const joined = elapsed();
  while (!stopAt()) {
    await sleep(rnd(4000, 6000)); // every patient's page refreshes about every 5 s
    const r = await call("status (patient)", "/api/status", { headers: { "x-token-ref": me.ref }, ip: me.ip });
    if (elapsed() - joined > leaves && !booked.get(phoneOf(i)).left) {
      await call("leave", "/api/leave", { method: "POST", headers: { "x-token-ref": me.ref }, ip: me.ip });
      booked.get(phoneOf(i)).left = true;
    }
  }
}

// a lurker who has no token just watches the board
async function lurker(i) {
  while (!stopAt()) {
    await call("status (visitor)", "/api/status", { ip: `192.168.${i % 250}.${(i * 7) % 250}` });
    await sleep(rnd(4000, 6000));
  }
}

// ---------- reception (two devices) ----------
const staffEvents = { next: 0, hold: 0, recall: 0, skip: 0, remove: 0, visit: 0, stale: 0 };
async function reception(deviceNo) {
  await sleep(2000 + deviceNo * 700);
  let lastHistory = 0;
  while (!stopAt()) {
    const st = await staff("state (reception)", "/api/staff/state");
    if (st.status !== 200) {
      await sleep(1000);
      continue;
    }
    const s = st.json.state;
    if (elapsed() - lastHistory > 10) {
      lastHistory = elapsed();
      await staff("consulted (reception)", "/api/staff/consulted?range=7d");
    }
    // act about every 1.5 s, like a busy front desk
    const acts = Math.floor(rnd(0, 2.5));
    for (let k = 0; k < acts; k++) {
      const roll = Math.random();
      const serving = s.serving;
      const held = s.queue.find((r) => r.status === "held");
      const waiting = s.queue.filter((r) => r.status === "waiting");
      let res;
      if (roll < 0.5) {
        res = await staff("call next", "/api/staff/queue/next", { method: "POST", body: { servingId: serving?.tokenId ?? null } });
        staffEvents.next++;
      } else if (roll < 0.6 && serving) {
        res = await staff("hold", "/api/staff/queue/hold", { method: "POST", body: { servingId: serving.tokenId } });
        staffEvents.hold++;
      } else if (roll < 0.68 && held) {
        res = await staff("put back", "/api/staff/queue/recall", { method: "POST", body: { tokenId: held.tokenId } });
        staffEvents.recall++;
      } else if (roll < 0.76 && serving) {
        res = await staff("skip", "/api/staff/queue/skip", { method: "POST", body: { tokenId: serving.tokenId } });
        staffEvents.skip++;
      } else if (roll < 0.8 && waiting.length > 3) {
        res = await staff("remove", "/api/staff/queue/remove", { method: "POST", body: { tokenId: waiting[waiting.length - 1].tokenId } });
        staffEvents.remove++;
      } else if (waiting.length) {
        res = await staff("visit type", "/api/staff/queue/visit-type", { method: "POST", body: { tokenId: waiting[0].tokenId, visitType: ["Consult", "Follow-up", "Procedure"][Math.floor(rnd(0, 3))] } });
        staffEvents.visit++;
      }
      if (res?.status === 409) staffEvents.stale++;
      if (res && ![200, 404, 409].includes(res.status)) problems.push(`reception action: unexpected ${res.status} ${JSON.stringify(res.json)?.slice(0, 120)}`);
    }
    await sleep(rnd(2500, 3500)); // the screen refreshes about every 3 s
  }
}

// ---------- someone trying things ----------
async function attacker() {
  const nasty = ["'; DROP TABLE patients;--", "\u0000", "<script>alert(1)</script>", "x".repeat(5000), "%", "../../etc/passwd"];
  let n = 0;
  while (!stopAt()) {
    n++;
    const ip = "203.0.113.66";
    const pick = nasty[n % nasty.length];
    await call("attack: junk booking", "/api/book", { method: "POST", ip, body: { phone: pick, fullName: pick, age: pick, gender: pick } });
    await call("attack: bad cookie", "/api/status", { ip, headers: { cookie: `lg_token=${encodeURIComponent(pick.slice(0, 30)).replace(/%25/g, "%")}` } });
    await call("attack: staff without login", "/api/staff/state", { ip });
    await call("attack: password guessing", "/api/staff/login", { method: "POST", ip, body: { username: "lipy.reception", password: `guess${n}` } });
    await call("attack: forged origin", "/api/staff/system", { method: "POST", ip, cookie: staffCookie, headers: { origin: "https://evil.example" }, body: { on: false } });
    await sleep(250);
  }
}

// ---------- server resources ----------
const samples = [];
async function sampler() {
  while (!stopAt()) {
    try {
      const rss = SERVER_PID ? Number(execSync(`ps -o rss= -p ${SERVER_PID}`).toString().trim()) / 1024 : 0;
      const conns = PSQL ? Number(execSync(`${PSQL} -c "select count(*) from pg_stat_activity where datname = current_database() and pid <> pg_backend_pid()"`).toString().trim()) : 0;
      samples.push({ rss, conns });
    } catch {}
    await sleep(1000);
  }
}

// ---------- the spike ----------
async function spike() {
  await sleep(SPIKE_AT * 1000);
  console.log(`  [${elapsed().toFixed(0)}s] spike: ${SPIKE} people scan the QR at the same moment, plus ${SPIKE * 2} page loads`);
  const base = 5000;
  const bursts = Array.from({ length: SPIKE }, (_, k) => bookOne(base + k, "book (spike)"));
  const reads = Array.from({ length: SPIKE * 2 }, (_, k) => call("status (spike)", "/api/status", { ip: `198.18.${k % 250}.${Math.floor(k / 250) + 1}` }));
  await Promise.all([...bursts, ...reads]);
  console.log(`  [${elapsed().toFixed(0)}s] spike done`);
}

// ---------- report ----------
const pct = (a, p) => (a.length ? [...a].sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(a.length * p))] : 0);

function report() {
  console.log("\n=== Latency (ms) and result codes ===");
  console.log("endpoint".padEnd(28), "count".padStart(6), "p50".padStart(7), "p95".padStart(7), "p99".padStart(7), "max".padStart(7), "  codes");
  for (const [label, arr] of [...lat].sort()) {
    const c = [...codes.get(label)].map(([k, v]) => `${k}:${v}`).join(" ");
    console.log(label.padEnd(28), String(arr.length).padStart(6), pct(arr, 0.5).toFixed(0).padStart(7), pct(arr, 0.95).toFixed(0).padStart(7), pct(arr, 0.99).toFixed(0).padStart(7), Math.max(...arr).toFixed(0).padStart(7), "  " + c);
  }
  let total = 0;
  let serverErrors = 0;
  let network = 0;
  for (const m of codes.values())
    for (const [k, v] of m) {
      total += v;
      if (k === "network-error") network += v;
      else if (k >= 500) serverErrors += v;
    }
  const secs = elapsed();
  console.log(`\nrequests: ${total} in ${secs.toFixed(0)}s (${(total / secs).toFixed(0)}/s average) | server errors (5xx): ${serverErrors} | network errors: ${network}`);
  console.log(`bookings: ${successes} succeeded of ${attempts} attempted | reception actions: ${JSON.stringify(staffEvents)}`);
  if (samples.length) {
    const rss = samples.map((s) => s.rss);
    const conns = samples.map((s) => s.conns);
    console.log(`server memory: start ${rss[0].toFixed(0)} MB, peak ${Math.max(...rss).toFixed(0)} MB, end ${rss.at(-1).toFixed(0)} MB | database connections: peak ${Math.max(...conns)}`);
  }
  if (problems.length) console.log(`\nPROBLEMS (${problems.length}), first 10:\n  ` + problems.slice(0, 10).join("\n  "));
}

// Every patient must see exactly what the database says about their own token.
async function verifyOwners() {
  if (!PSQL) return;
  const rows = execSync(`${PSQL} -c "select id || ':' || status from tokens"`).toString().trim().split("\n");
  const status = new Map(rows.map((r) => r.split(":")));
  let checked = 0;
  let wrong = 0;
  const entries = [...booked.entries()];
  for (let k = 0; k < entries.length; k += 25) {
    await Promise.all(
      entries.slice(k, k + 25).map(async ([phone, me]) => {
        const id = me.ref.slice(0, me.ref.lastIndexOf("."));
        const r = await call("status (final check)", "/api/status", { headers: { "x-token-ref": me.ref }, ip: me.ip });
        const db = status.get(id);
        checked++;
        const shouldSee = db !== "left";
        if (r.status !== 200 || (r.json.my !== null) !== shouldSee || (shouldSee && r.json.my.tokenNo !== me.tokenNo)) {
          wrong++;
          if (wrong <= 5) problems.push(`${phone}: database says ${db}, the page shows ${JSON.stringify(r.json?.my?.status ?? null)}`);
        }
      }),
    );
  }
  console.log(`\n  owner check: ${checked} patients compared with the database, ${wrong} mismatches`);
}

function checkDatabase() {
  if (!PSQL) return true;
  const q = (sql) => execSync(`${PSQL} -c "${sql.replace(/"/g, '\\"')}"`).toString().trim();
  console.log("\n=== Database integrity ===");
  const checks = [
    ["token numbers are unique within each session", "select count(*) from (select session_id, token_no from tokens group by 1,2 having count(*) > 1) x", "0"],
    ["token numbers run 1..N with no gaps (counter == highest number == count)", "select count(*) from sessions s where s.last_token <> (select count(*) from tokens t where t.session_id = s.id) or s.last_token <> (select coalesce(max(token_no),0) from tokens t where t.session_id = s.id)", "0"],
    ["at most one patient being served per session", "select count(*) from (select session_id from tokens where status = 'serving' group by 1 having count(*) > 1) x", "0"],
    ["no patient holds two active tokens in a session", "select count(*) from (select session_id, patient_id from tokens where status in ('waiting','serving','held') group by 1,2 having count(*) > 1) x", "0"],
    ["every token has a patient", "select count(*) from tokens t left join patients p on p.id = t.patient_id where p.id is null", "0"],
    ["every token was audited as booked", "select count(*) from tokens t where not exists (select 1 from token_events e where e.token_id = t.id and e.action = 'booked')", "0"],
    ["finished tokens have a finish time", "select count(*) from tokens where status in ('done','no_show','left') and completed_at is null", "0"],
    ["served tokens have a call time", "select count(*) from tokens where status in ('serving','done') and called_at is null", "0"],
    ["only valid statuses", "select count(*) from tokens where status not in ('waiting','serving','held','done','left','no_show')", "0"],
    ["tables and hours intact", "select (select count(*) from pg_tables where schemaname = 'public' and tablename <> 'schema_migrations') || '/' || (select count(*) from schedule_slots)", "6/7"],
  ];
  let ok = true;
  for (const [name, sql, want] of checks) {
    const got = q(sql);
    const pass = got === want;
    if (!pass) ok = false;
    console.log(`  ${pass ? "PASS" : "FAIL"}  ${name}${pass ? "" : `  (got ${got}, wanted ${want})`}`);
  }
  const tokens = Number(q("select count(*) from tokens"));
  const patients = Number(q("select count(*) from patients"));
  const dist = q("select string_agg(status || ':' || n, '  ') from (select status, count(*) n from tokens group by 1 order by 1) x");
  console.log(`  tokens in database: ${tokens} (bookings that succeeded: ${successes}); patients: ${patients}; by status: ${dist}`);
  if (tokens !== successes) {
    // leaving and re-booking is not simulated, so these should match exactly
    console.log(`  FAIL  token count does not match successful bookings`);
    ok = false;
  }
  return ok;
}

// ---------- run ----------
console.log(`Load test against ${BASE}: ${PATIENTS} patients over ${RAMP}s, a spike of ${SPIKE}, two reception devices, an attacker, for ${DURATION}s`);
await staffLogin();
await openTheDoors();
const state0 = await staff("setup", "/api/staff/state");
console.log(`  starting state: ${state0.json?.state?.state}, ${state0.json?.state?.queue?.length ?? "?"} in the queue`);

await Promise.all([
  ...Array.from({ length: PATIENTS }, (_, i) => patient(i)),
  ...Array.from({ length: 30 }, (_, i) => lurker(i)),
  reception(0),
  reception(1),
  attacker(),
  spike(),
  sampler(),
]);
// the receptionist must still be able to log in (from another address) after the guessing
const relogin = await call("staff login (after attack)", "/api/staff/login", { method: "POST", body: { username: STAFF_USER, password: STAFF_PASS }, ip: "10.99.0.2" });
if (relogin.status !== 200) problems.push(`the receptionist could not log in after the attack (${relogin.status})`);
await verifyOwners();
report();
const dbOk = checkDatabase();
const bad = problems.length > 0 || [...codes.values()].some((m) => [...m].some(([k]) => k === "network-error" || k >= 500));
console.log(`\nRESULT: ${bad || !dbOk ? "PROBLEMS FOUND" : "PASSED"}`);
process.exit(bad || !dbOk ? 1 : 0);
