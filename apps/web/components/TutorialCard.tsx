import ShadowChatButton from '@/components/ShadowChatButton';
import type { MasterTutorialCard } from '@/components/helpContent';

interface TutorialCardProps {
  readonly card: MasterTutorialCard;
  /** What it is painted on in the new look: the plank, the lettering of its name, and of what each line is. */
  readonly painted?: { readonly plank: string; readonly name: string; readonly lead: string };
}

export default function TutorialCard({ card, painted }: TutorialCardProps) {
  return (
    <article className={painted?.plank ?? 'border border-[color:color-mix(in_srgb,currentColor_26%,transparent)] p-4'}>
      <h3 className={painted?.name ?? 'text-base font-black'}>{card.title}</h3>
      <div className={painted ? undefined : 'mt-3 space-y-2 text-sm leading-6 opacity-80'}>
        <p><span className={painted?.lead ?? 'font-bold'}>Purpose:</span> {card.purpose}</p>
        <p><span className={painted?.lead ?? 'font-bold'}>Who uses it:</span> {card.whoUsesIt}</p>
        <p><span className={painted?.lead ?? 'font-bold'}>Current status:</span> {card.currentStatus}</p>
      </div>
      <div className={painted ? undefined : 'mt-4'}>
        <ShadowChatButton context={card.title} label="Open SHADOW Chat" />
      </div>
    </article>
  );
}
