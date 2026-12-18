import { titlePair } from '../src/titlePairs';

export function TitlePairLink({ kind, id }: { kind: 'anime' | 'manga'; id: number }) {
  const pair = titlePair(kind, id);
  if (!pair) return null;
  return (
    <a
      href={pair.href}
      className="inline-flex min-h-11 items-center gap-2 text-sm font-medium text-primary hover:underline underline-offset-4"
    >
      {pair.label}
      <span aria-hidden="true">→</span>
    </a>
  );
}
