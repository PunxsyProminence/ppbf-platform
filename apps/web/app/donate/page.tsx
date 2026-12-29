import type { Metadata } from "next";
import Link from "next/link";

import DonationQr from "@/components/DonationQr";
import RoomSwitch from "@/components/look/RoomSwitch";
import { getOperatingOrganizationProfile } from "@/src/server/pilot/organizationProfileStore";
import { DONATION_LINKS } from "@/src/shared/donationLinks";

import room from "./DonateRoom.module.css";

/* The public donate page, and printed, the gym's donation sign (Jason
   2026-12-02, "Both"). Two Stripe-hosted links, each as a button and a QR
   code; no payment code here. The adult $20 is a suggested donation, never a
   fee, and no tax claim is made on a button or a code
   (OD-2026-11-12-002, -003, -004). */
export async function generateMetadata(): Promise<Metadata> {
  const gym = await getOperatingOrganizationProfile();
  return {
    title: "Donate",
    description: `Donate to ${gym.legalName}.`,
    alternates: { canonical: `${gym.url}/donate` },
  };
}

const CHOICES = [
  { link: DONATION_LINKS.oneTime, label: "Donate", button: "btn" },
  { link: DONATION_LINKS.monthly, label: "Suggested monthly donation", button: "btn btn--ghost" },
];

/* On paper only the sign prints: the session bar, the job bar and anything
   else the layout draws are left off, and the two codes stay side by side
   (a letter page is narrower than the screen breakpoint). The design system
   hides buttons on paper; here they stay, as the names of the codes. */
const PRINT_RULES = `@media print {
  body *:not(:has(.donate-sign)):not(.donate-sign):not(.donate-sign *) { display: none !important; }
  .donate-page { min-height: 0 !important; }
  .donate-sign { padding: 0 !important; break-inside: avoid; }
  .donate-sign, .donate-sign * { color: #000 !important; }
  .donate-choices { grid-template-columns: 1fr 1fr !important; }
  .donate-qr { width: 2.75in !important; }
  .donate-sign .donate-choices a { display: block !important; border: 0 !important; background: none !important; text-decoration: none !important; font-size: 16pt !important; }
}`;

/* Both looks are this one drawing. The new one adds clothes that are worn on
   screen only, so the printed sign cannot differ between them. */
function DonateSign({ gym, dressed }: { gym: { shortName: string; legalName: string }; dressed: boolean }) {
  const wear = (part: string) => (dressed ? ` ${part}` : "");
  return (
    <main className="donate-page on-canvas min-h-screen">
      <style>{PRINT_RULES}</style>
      <article className={`donate-sign mx-auto w-full max-w-[760px] px-[var(--s5)] py-[var(--s7)] text-center lg:px-[var(--s6)]${wear(room.sign)}`}>
        <div className={dressed ? room.board : undefined}>
          <h1 className="t-command" style={{ fontSize: "var(--t-2xl)" }}>
            Support {gym.shortName}
          </h1>
          <p className="t-body mt-[var(--s3)]" style={{ fontSize: "var(--t-md)" }}>
            {gym.legalName}
          </p>
          <p className="t-body mt-[var(--s3)]" style={{ fontSize: "var(--t-md)" }}>
            Scan a code with your phone camera.
          </p>
        </div>

        <div className={`donate-choices mt-[var(--s5)] grid gap-[var(--s5)] sm:grid-cols-2${wear(room.counter)}`}>
          {CHOICES.map(({ link, label, button }) => (
            <div key={link} className={`flex flex-col items-center gap-[var(--s3)]${wear(room.can)}`}>
              <DonationQr link={link} label={label} className="donate-qr w-full max-w-[18rem]" />
              <a href={link} target="_blank" rel="noopener noreferrer" className={button}>
                {label}
              </a>
            </div>
          ))}
        </div>

        <p data-paper={dressed ? "" : undefined} className={`t-body mx-auto mt-[var(--s5)] max-w-[68ch]${wear(room.note)}`} style={{ fontSize: "var(--t-md)" }}>
          Cost is never a barrier to training here. Youth train free, and the adult $20 a month is a suggested donation, not a fee.
        </p>
        <p className={`screen-only t-body mt-[var(--s3)]${wear(room.foot)}`}>
          <Link href="/refund-policy">Donations, refunds and cancellations</Link>
        </p>
        <p className={`screen-only mt-[var(--s5)]${wear(room.foot)}`}>
          <Link href="/" className="btn btn--ghost">
            Back to the front page
          </Link>
        </p>
      </article>
    </main>
  );
}

export default async function DonatePage() {
  const { shortName, legalName } = await getOperatingOrganizationProfile();
  const sign = (dressed: boolean) => <DonateSign gym={{ shortName, legalName }} dressed={dressed} />;

  return <RoomSwitch room="donate" old={sign(false)} rebuilt={sign(true)} />;
}
