import Image from "next/image";
import Link from "next/link";

export const metadata = { title: "Privacy | Dr. Lipy Gupta" };

const SECTIONS: [string, string][] = [
  ["What we collect", "When you get a token we ask for your name and mobile number. Your age and gender are optional. We also keep the time you registered, the times of your visits to the clinic, and whether you agreed to receive clinic offers and updates."],
  ["Why we collect it", "To run the queue, to tell you when your turn is close, and to contact you about your visit. We only send clinic offers and updates if you ticked the box asking for them, and you can ask us to stop at any time."],
  ["Who can see it", "Only the clinic's staff. Other patients never see your name or number. We do not sell your details or share them for advertising. They are kept with the trusted services that run this website and store its data."],
  ["How long we keep it", "We keep your details so you do not have to enter them again at your next visit. You can ask us to delete them at any time."],
  ["Your choices", "You can ask to see, correct or delete your details, or withdraw your consent to offers and updates, by telling the reception or calling the clinic."],
  ["Keeping it safe", "Your details are stored on secure servers and only the clinic's staff can sign in to see them. Please do not share your token screen with anyone you do not trust."],
  ["Contact", "Dr. Lipy Gupta, S-34, Green Park Family Medicine Clinic, Block S, Green Park Market, Green Park, New Delhi 110016. Phone +91-9811728073 or +91-8851081257. Email drlipygupta@gmail.com."],
];

export default function Privacy() {
  return (
    <>
      <header className="nav"><div className="wrap"><Image src="/logo.webp" alt="Dr. Lipy Gupta" width={514} height={141} priority className="logo" /></div></header>
      <main>
        <div className="wrap">
          <div className="narrow">
            <Link href="/">← Back to token desk</Link>
            <section className="card">
              <h1 className="disp" style={{ fontSize: 30, marginBottom: 6 }}>Privacy</h1>
              <p className="muted" style={{ margin: "0 0 4px" }}>How we look after the details you give us when you get a token.</p>
              {SECTIONS.map(([title, text]) => (
                <div key={title}>
                  <h2 style={{ marginTop: 20 }}>{title}</h2>
                  <p className="muted" style={{ margin: 0 }}>{text}</p>
                </div>
              ))}
            </section>
          </div>
        </div>
      </main>
    </>
  );
}
