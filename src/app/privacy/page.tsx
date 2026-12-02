import Image from "next/image";
import Link from "next/link";

export const metadata = { title: "Privacy | Dr. Lipy Gupta" };

export default function Privacy() {
  return (
    <>
      <header className="nav"><div className="wrap"><Image src="/logo.webp" alt="Dr. Lipy Gupta" width={514} height={141} priority className="logo" /></div></header>
      <main>
        <div className="wrap">
          <div className="narrow">
            <Link href="/">← Back to token desk</Link>
            <section className="card">
              <h1 className="disp" style={{ fontSize: 30, marginBottom: 10 }}>Privacy</h1>
              <p className="note" style={{ fontSize: 14 }}>Placeholder text. The clinic will replace this with its final privacy notice.</p>
              <h2 style={{ marginTop: 22 }}>What we save</h2>
              <p className="muted" style={{ margin: 0 }}>Your name, age, gender and mobile number, and the time you registered.</p>
              <h2 style={{ marginTop: 18 }}>Why</h2>
              <p className="muted" style={{ margin: 0 }}>To run the queue and to contact you about your visit. We only send clinic offers and updates if you ticked the box asking for them.</p>
              <h2 style={{ marginTop: 18 }}>Who can see it</h2>
              <p className="muted" style={{ margin: 0 }}>Only the clinic staff. Other patients never see your name or number.</p>
              <h2 style={{ marginTop: 18 }}>Deleting your details</h2>
              <p className="muted" style={{ margin: 0 }}>Ask at the reception or call the clinic and your details will be deleted.</p>
            </section>
          </div>
        </div>
      </main>
    </>
  );
}
