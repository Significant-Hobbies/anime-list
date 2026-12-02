import { Link, type HistoryState } from '@tanstack/react-router';
import type { AnimeSeriesContext, AnimeSeriesEntry } from '@/lib/types';
import { getAnimeDetailHref } from '@/lib/utils';

type DetailLinkState = (previous: HistoryState) => HistoryState;

function SeriesTitleLink({ entry, state }: { entry: AnimeSeriesEntry; state: DetailLinkState }) {
  const className = 'break-words text-primary hover:underline';
  if (entry.inCatalog) {
    return (
      <Link to={getAnimeDetailHref(entry.id)} state={state} className={className}>
        {entry.title}
      </Link>
    );
  }
  return (
    <a href={`https://myanimelist.net/anime/${entry.id}`} className={className}>
      {entry.title}
    </a>
  );
}

function SeriesEntries(props: {
  title: string;
  entries: AnimeSeriesEntry[];
  state: DetailLinkState;
}) {
  const { title, entries, state } = props;
  if (!entries.length) return null;
  return (
    <div className="space-y-1">
      <p className="font-medium text-foreground">{title}</p>
      <ul className="space-y-1.5">
        {entries.map((entry) => (
          <li key={entry.id}>
            <SeriesTitleLink entry={entry} state={state} />
            <span className="ml-1 text-muted-foreground">· {entry.watchStatus || 'Untracked'}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function AnimeSeriesOrder(props: { series: AnimeSeriesContext; state: DetailLinkState }) {
  const { series, state } = props;
  return (
    <div className="mt-2 space-y-1.5 text-xs leading-snug text-muted-foreground">
      {series.watchFirst && (
        <p>
          Watch first <SeriesTitleLink entry={series.watchFirst} state={state} />
        </p>
      )}
      {!series.watchFirst && series.earlier.length > 0 && <p>Earlier installments watched</p>}
      <details>
        <summary className="cursor-pointer font-medium text-foreground">
          Series installments
        </summary>
        <div className="mt-2 space-y-2">
          <SeriesEntries title="Earlier installments" entries={series.earlier} state={state} />
          <SeriesEntries
            title="Other matching installments"
            entries={series.matching}
            state={state}
          />
        </div>
      </details>
    </div>
  );
}

export default function AnimeRecommendationDetails(props: {
  matches?: string[];
  series?: AnimeSeriesContext;
  state: DetailLinkState;
}) {
  const { matches, series, state } = props;
  return (
    <>
      {!!matches?.length && (
        <p className="text-xs text-primary">Matches your taste: {matches.join(', ')}</p>
      )}
      {series && <AnimeSeriesOrder series={series} state={state} />}
    </>
  );
}
