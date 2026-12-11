/**
 * What just happened, under a page's title. It sits on the ground, not on paper: ochre as text, the
 * one accent that reads there.
 */
export function PageNote({ text }: { text: string | null }) {
  return text ? <p className="mt-2 text-sm text-[var(--ochre-light)]">{text}</p> : null;
}
