import Link from 'next/link';
import type { CSSProperties, ReactNode } from 'react';

import type { PublicGearProduct } from '@/src/server/pilot/gearCatalog';
import { GEAR_AVAILABILITY_LABEL, GEAR_INTRO, buyWords, canBuyOnline, gearPriceLine, gearShelves, isWholeStore, noBuyLine } from '@/src/shared/publicGear';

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
  /** What the gym has for sale, and the store it is in. Null while there is nothing: no shelf, and no door to one. */
  readonly shop: { readonly products: readonly PublicGearProduct[]; readonly href: string } | null;
  readonly smallPrint: ReactNode;
}

/** The page's list runs from who trains here, and their parents, to who helps out: six cards, and then the rest. */
const CARDS = 6;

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

/** What fits in the window. The rest is one press away, in the store. */
const IN_THE_WINDOW = 6;

/** The shop's rail: a price tag on a string for each thing, under the name of what a person came for. */
function Shop({ products, href }: NonNullable<FrontWindowProps['shop']>) {
  const shelves = gearShelves(products);
  // Whole shelves in order, so "Start here" is never the one cut off.
  const shown = new Set(shelves.flatMap((shelf) => shelf.items).slice(0, IN_THE_WINDOW));
  return (
    <section id="shop" className={s.shop} data-own aria-labelledby="shop-heading">
      <h2 id="shop-heading">Gear Store</h2>
      <p>{GEAR_INTRO}</p>
      <div className={s.rails}>
        {shelves.map((shelf) => ({ ...shelf, items: shelf.items.filter((item) => shown.has(item)) })).filter((shelf) => shelf.items.length > 0).map((shelf) => (
          <div key={shelf.name} className={s.rail} style={{ '--n': Math.min(shelf.items.length, 3) } as CSSProperties}>
            <h3>{shelf.name}</h3>
            <ul>
              {shelf.items.map((item) => (
                <li key={item.product_id} data-paper>
                  <h4>{item.name}</h4>
                  {item.brand ? <p>By {item.brand}</p> : null}
                  <p className={isWholeStore(item) ? undefined : s.price}>{gearPriceLine(item)}</p>
                  <p className={s.stock}>{isWholeStore(item) ? null : GEAR_AVAILABILITY_LABEL[item.availability]}</p>
                  {canBuyOnline(item)
                    ? <a href={item.checkout_url} target="_blank" rel="noopener noreferrer" className={s.buy}>{buyWords(item)}<span className="sr-only">: {item.name}</span></a>
                    : <p>{noBuyLine(item)}</p>}
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
      <Link href={href} className={s.shopDoor}>{products.length > IN_THE_WINDOW ? 'See more in the store' : 'Open the store'}</Link>
    </section>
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
                {page.shop ? <a href="#shop">Gear Store</a> : null}
                <Link href="/login">Log In</Link>
              </div>
              <p>{page.statement}</p>
            </div>
          </div>
        </section>

        <section id="programs" className={s.shelf} data-own aria-labelledby="programs-heading">
          <h2 id="programs-heading">Programs</h2>
          <p>{page.programsIntro}</p>
          <Cards of={page.programs.slice(0, CARDS)} className={s.cards} />
          <Cards of={page.programs.slice(CARDS)} className={s.help} />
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

        {/* Away from the donation sheet, so neither asks over the other. */}
        {page.shop ? <Shop {...page.shop} /> : null}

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
          <div className={s.stack}>
            <section id="support" className={s.giving} data-paper aria-labelledby="support-heading">
              <h2 id="support-heading">Support {page.shortName}</h2>
              {page.giving}
            </section>
            <section id="technology" className={s.wall} aria-labelledby="technology-heading">
              <h2 id="technology-heading">Technology Supporting Development</h2>
              <p>{page.technology}</p>
            </section>
          </div>
          <section id="about" className={s.registry} data-paper aria-labelledby="about-heading">
            <h2 id="about-heading">Nonprofit &amp; Leadership</h2>
            <dl>{page.registry}</dl>
          </section>
        </div>

        <footer className={s.foot}>{page.smallPrint}</footer>
      </div>
    </main>
  );
}
