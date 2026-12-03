import Image from "next/image";
import Link from "next/link";
import type { PublicStatus } from "@/lib/server/public-status";
import { DAY_NAMES, formatHHMM, istParts } from "@/lib/time";

function leadWords(min: number) {
  if (min === 60) return "1 hour";
  if (min === 120) return "2 hours";
  if (min === 90) return "1 hour 30 minutes";
  return `${min} minutes`;
}

function leadText(min: number, ref: string, atZero: string) {
  return min === 0 ? atZero : `${leadWords(min)} before ${ref}`;
}

export function Timings({ status, now }: { status: PublicStatus; now: number }) {
  const today = istParts(now).dow;
  return (
    <section className="card" aria-labelledby="timings-h" id="timings">
      <h3 id="timings-h">Clinic timings</h3>
      <p className="muted" style={{ margin: "0 0 8px", fontSize: 14 }}>
        Bookings open {leadText(status.leadOpenMin, "opening time", "at opening time")} and close {leadText(status.leadStopMin, "closing time", "at closing time")}.
      </p>
      {status.timings.map(({ day, rows }) => (
        <div key={day} className={`trow${day === today ? " today" : ""}`}>
          <span><b>{DAY_NAMES[day]}</b>{day === today && <> <span className="tag">Today</span></>}</span>
          <span className={`num${rows.length ? "" : " muted"}`} style={{ textAlign: "right" }}>
            {rows.length === 0 ? "Closed" : rows.map((r) => formatHHMM(r.opens) + " to " + formatHHMM(r.closes)).join(" | ")}
          </span>
        </div>
      ))}
    </section>
  );
}

const IMAGES = [
  { src: "/steps/step-1-scan.webp", alt: "Step 1. Scan the clinic QR code, or open the link, from anywhere." },
  { src: "/steps/step-2-details.webp", alt: "Step 2. Enter your details to get your token at once." },
  { src: "/steps/step-3-reception.webp", alt: "Step 3. Reach the clinic in time and show your token number at the reception." },
];

export function HowItWorks() {
  return (
    <section className="card" aria-labelledby="how-h">
      <h3 id="how-h">How it works</h3>
      <div className="strip">
        {IMAGES.map((i) => (
          <Image key={i.src} src={i.src} alt={i.alt} width={1254} height={1254} sizes="(max-width: 720px) 92vw, 680px" loading="lazy" />
        ))}
      </div>
    </section>
  );
}

const MAPS = "https://maps.app.goo.gl/2UazdyCuKP5An1ZR6";

export function Footer() {
  return (
    <footer className="foot" id="contact">
      <div className="wrap cols">
        <div>
          <h4>About us</h4>
          <p>Dr. Lipy Gupta is a renowned dermatologist and cosmetologist in Delhi, known for her expertise in advanced skin, hair, and laser treatments. With years of clinical experience and a patient-first approach, she offers customized solutions for acne, pigmentation, anti-aging, hair fall, and cosmetic dermatology concerns.</p>
        </div>
        <div>
          <h4>Quick links</h4>
          <ul>
            <li><a href="#main">Home</a></li>
            <li><a href="#timings">Clinic timings</a></li>
            <li><a href="#contact">Contact</a></li>
            <li><Link href="/privacy">Privacy &amp; Policy</Link></li>
          </ul>
        </div>
        <div>
          <h4>Contact info</h4>
          <ul>
            <li>S-34, Green Park Family Medicine Clinic<br />Block S, Green Park Market, Green Park<br />New Delhi-110016</li>
            <li><a href="tel:+919811728073">+91-9811728073</a></li>
            <li><a href="tel:+918851081257">+91-8851081257</a></li>
            <li><a href="mailto:drlipygupta@gmail.com">drlipygupta@gmail.com</a></li>
          </ul>
        </div>
        <div>
          <h4>Find us</h4>
          <div className="mapbox">
            {/* The whole map is one link: a tap anywhere opens Google Maps. */}
            <a className="maplink" href={MAPS} target="_blank" rel="noopener noreferrer" aria-label="Open the clinic in Google Maps" />
            <iframe
              title="Dr. Lipy Gupta clinic on Google Maps"
              src="https://www.google.com/maps/embed?pb=!1m18!1m12!1m3!1d3504.460224066749!2d77.20202499999999!3d28.555939799999997!2m3!1f0!2f0!3f0!3m2!1i1024!2i768!4f13.1!3m3!1m2!1s0x390ce273a60d2ab9%3A0x9df80e32709cc806!2sDr%20Lipy%20Gupta!5e0!3m2!1sen!2sin!4v1796209300550!5m2!1sen!2sin"
              width="600"
              height="450"
              style={{ border: 0 }}
              allowFullScreen
              loading="lazy"
              tabIndex={-1}
              referrerPolicy="strict-origin-when-cross-origin"
            />
          </div>
          <p style={{ margin: "10px 0 0" }}><a href={MAPS} target="_blank" rel="noopener noreferrer">Open in Google Maps</a></p>
        </div>
      </div>
    </footer>
  );
}
