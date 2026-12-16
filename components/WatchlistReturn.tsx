import { Link } from '@tanstack/react-router';
import { ArrowRight } from 'lucide-react';

export function WatchlistReturn({ medium }: { medium: 'anime' | 'manga' }) {
  return (
    <Link
      to={medium === 'anime' ? '/watchlist' : '/manga/watchlist'}
      className="mt-1 flex min-h-11 items-center justify-center gap-2 rounded-sm text-sm font-semibold text-primary hover:underline focus-visible:outline-2 focus-visible:outline-primary"
    >
      View {medium} watchlist
      <ArrowRight className="size-4" aria-hidden="true" />
    </Link>
  );
}
