import Link from 'next/link';
import type { ReactNode } from 'react';

import s from './FrontWindow.module.css';

interface Worded { readonly title: string; readonly words: ReactNode }

/** What the front page says, made once in page.tsx for both drawings of it. */
export interface FrontWindowProps {
  readonly brand: string;
  readonly shortName: string;
  readonly motto: ReactNode;
  readonly statement: ReactNode;
  readonly mission: ReactNode;
  readonly promise: string;
  readonly theRoom: ReactNode;
  readonly photos: ReactNode;
  readonly record: ReactNode;
  readonly figures: readonly { readonly figure: string; readonly words: ReactNode }[];
  readonly programsIntro: ReactNode;
  readonly programs: readonly Worded[];
  readonly principles: readonly Worded[];
  readonly intake: ReactNode;
  readonly form: ReactNode;
  readonly questions: readonly Worded[];
  readonly technology: ReactNode;
  readonly registry: ReactNode;
  readonly giving: ReactNode;
  readonly smallPrint: ReactNode;
}

/** The programs that are ways to train come first on the page's list; the rest are ways to help. */
const WAYS_TO_TRAIN = 6;

function Cards({ of, className }: { readonly of: readonly Worded[]; readonly className: string }) {
  return (
    <div className={className}>
      {of.map(({ title, words }) => (
        <article key={title} className={s.card} data-paper>
          <h3>{title}</h3>
          {words}
        </article>
      ))}
    </div>
  );
}

/**
 * THE FRONT WINDOW: the home page in the new look, a gym's shop window seen from
 * the street. It draws, and says nothing of its own but the sign's "Come on in":
 * every fact, link and form is handed to it by page.tsx, the same ones the old
 * drawing shows. "Kids train free." is the page's own sentence, off the youth card.
 *
 * The words say "the form below", so the form stays under the programs and the
 * questions at every width.
 */
export default function FrontWindow(page: FrontWindowProps) {
  return (
    <main>
      <div className={s.street}>
        <section className={s.window} data-own aria-labelledby="front-window">
          {page.brand ? <p className={s.name}>{page.brand}</p> : null}
          <div className={s.panes}>
            <div className={s.pane}>
              <p className={s.sign}><b>Come on in</b> <span>Kids train free.</span></p>
            </div>
            <div className={s.pane}>
              <h1 id="front-window">{page.motto}</h1>
              <a href="#interest-intake" className={s.plate}>Get in Touch</a>
              <div className={s.doors}>
                <a href="#programs">Learn About Our Programs</a>
                <a href="#support">Donate</a>
                <Link href="/login">Log In</Link>
                <Link href="/store">Equipment Store</Link>
              </div>
              <p>{page.statement}</p>
            </div>
          </div>
        </section>

        <section id="programs" className={s.shelf} data-own aria-labelledby="programs-heading">
          <h2 id="programs-heading">Programs</h2>
          <p>{page.programsIntro}</p>
          <Cards of={page.programs.slice(0, WAYS_TO_TRAIN)} className={s.cards} />
          <Cards of={page.programs.slice(WAYS_TO_TRAIN)} className={s.help} />
        </section>

        <div className={s.pair}>
          <section id="public-faq" className={s.board} data-own aria-labelledby="faq-heading">
            <h2 id="faq-heading">Questions People Ask</h2>
            {page.questions.map(({ title, words }) => (
              <details key={title}>
                <summary>{title}</summary>
                {words}
              </details>
            ))}
          </section>
          <section id="how-we-train" className={s.rules} data-paper aria-labelledby="how-we-train-heading">
            <h2 id="how-we-train-heading">How We Train</h2>
            <ol>
              {page.principles.map(({ title, words }) => <li key={title}><h3>{title}</h3>{words}</li>)}
            </ol>
          </section>
        </div>

        <section id="interest-intake" className={s.intake} data-paper aria-labelledby="interest-heading">
          <div>
            <h2 id="interest-heading">Get in Touch</h2>
            <p>{page.intake}</p>
          </div>
          {page.form}
        </section>

        <section id="the-room" className={s.wall} aria-labelledby="room-heading">
          <h2 id="room-heading">The Room</h2>
          <p>{page.theRoom}</p>
          <div className={s.photos}>{page.photos}</div>
        </section>

        <div className={s.pair}>
          <section id="mission" className={s.wall} aria-labelledby="mission-heading">
            <h2 id="mission-heading">Our Mission</h2>
            <p>{page.mission}</p>
            <p className={s.promise} data-paper>{page.promise}</p>
          </section>
          <section className={s.wall} aria-labelledby="proof-heading">
            <h2 id="proof-heading">Proven Track Record</h2>
            <p>{page.record}</p>
            <ul className={s.tickets}>
              {page.figures.map(({ figure, words }) => <li key={figure} data-paper><b>{figure}</b> <span>{words}</span></li>)}
            </ul>
          </section>
        </div>

        <div className={s.pair}>
          <section id="support" className={s.giving} data-paper aria-labelledby="support-heading">
            <h2 id="support-heading">Support {page.shortName}</h2>
            {page.giving}
          </section>
          <section id="about" className={s.registry} data-paper aria-labelledby="about-heading">
            <h2 id="about-heading">Nonprofit &amp; Leadership</h2>
            <dl>{page.registry}</dl>
          </section>
        </div>

        <section id="technology" className={s.wall} aria-labelledby="technology-heading">
          <h2 id="technology-heading">Technology Supporting Development</h2>
          <p>{page.technology}</p>
        </section>

        <footer className={s.foot}>{page.smallPrint}</footer>
      </div>
    </main>
  );
}
