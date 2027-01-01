import s from './GearDesk.module.css';

/** What a form on the gear desk still needs, box by box. It only reads what is typed; what may be saved is the page's to say. */
export default function Needed({ what, list }: { readonly what: string; readonly list: readonly (readonly [string, boolean])[] }) {
  return (
    <div>
      <p>{what}</p>
      <ul>
        {list.map(([one, there]) => (
          <li key={one} className={there ? s.there : undefined}>
            <i aria-hidden="true">{there ? '✓' : ''}</i>
            <span>{one}<span className="sr-only">{there ? ': done' : ': still needed'}</span></span>
          </li>
        ))}
      </ul>
    </div>
  );
}
