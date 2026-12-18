import { titlePair } from './titlePairs';
/**
 * Pure function: rewrite an SPA shell's HTML for a detail page.
 *
 * Used by Pages Functions to serve crawlable HTML for /anime/:id and
 * /manga/:id routes. Replaces the <!-- seo:start/end --> head block,
 * inserts JSON-LD, and injects a crawlable SSR summary after <div id="root">.
 *
 * Escaping: all interpolated values are HTML-escaped. The JSON-LD block
 * is JSON.stringify'd (which escapes </script> as <\/script> in JSON
 * strings — but we also replace bare </script> in the serialized JSON
 * to be safe).
 */

export interface SeoEntry {
  id: number;
  title: string;
  titleEnglish?: string | null;
  type?: string | null;
  synopsis: string;
  score?: number | null;
  scoredBy?: number | null;
  genres: string[];
  year?: number | null;
  episodes?: number | null;
  chapters?: number | null;
  volumes?: number | null;
  image?: string | null;
  status?: string | null;
}

export type SeoKind = 'anime' | 'manga';

export interface RewriteOptions {
  origin: string;
  kind: SeoKind;
  entry: SeoEntry;
}

// ── HTML escaping ───────────────────────────────────────────────────────

const HTML_ENTITIES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

export function escapeHtml(s: string): string {
  return s.replace(/[\x26\x3c\x3e\x22\x27]/g, (char) => HTML_ENTITIES[char]);
}

export function escapeJsonLd(s: string): string {
  // JSON.stringify handles most escaping; just neutralize </script> sequences
  return s.replace(/<\/script/gi, '<\\/script');
}

// ── JSON-LD ─────────────────────────────────────────────────────────────

export function buildJsonLd(entry: SeoEntry, kind: SeoKind, canonicalUrl: string): object {
  const base: Record<string, unknown> = {
    '@context': 'https://schema.org',
    name: entry.title,
    alternateName: entry.titleEnglish || undefined,
    description: entry.synopsis,
    url: canonicalUrl,
    genre: entry.genres,
    sameAs: `https://myanimelist.net/${kind}/${entry.id}`,
  };

  if (entry.image) base.image = entry.image;
  if (entry.year) base.dateCreated = String(entry.year);

  if (entry.score != null && entry.score > 0) {
    base.aggregateRating = {
      '@type': 'AggregateRating',
      ratingValue: entry.score,
      bestRating: 10,
      ...(entry.scoredBy ? { ratingCount: entry.scoredBy } : {}),
    };
  }

  if (kind === 'anime') {
    if (entry.type === 'Movie') {
      base['@type'] = 'Movie';
    } else {
      base['@type'] = 'TVSeries';
      if (entry.episodes != null) base.numberOfEpisodes = entry.episodes;
    }
  } else {
    base['@type'] = 'Book';
    base.bookFormat = 'https://schema.org/GraphicNovel';
    // A chapter count is not a printed page count.
  }

  // Remove undefined values
  const clean: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(base)) {
    if (v !== undefined && v !== null) clean[k] = v;
  }
  return clean;
}

// ── Head block ──────────────────────────────────────────────────────────

export function buildHeadBlock(entry: SeoEntry, kind: SeoKind, canonicalUrl: string): string {
  const titleEsc = escapeHtml(entry.title);
  const kindLabel = kind === 'anime' ? 'anime' : 'manga';
  const desc =
    entry.synopsis.slice(0, 300) ||
    `Discover ${entry.title} — ${kindLabel} details, score, genres, and more on Anime List.`;
  const descEsc = escapeHtml(desc);
  const titleFull = `${titleEsc} — Anime List`;

  const ogImage = entry.image || '/og.png';

  const jsonLd = buildJsonLd(entry, kind, canonicalUrl);
  const jsonLdStr = escapeJsonLd(JSON.stringify(jsonLd));

  return [
    `<title>${titleFull}</title>`,
    `<link rel="mcp-server" href="https://anime.significanthobbies.com/api/mcp" />`,
    `<meta name="ai-summary" content="${descEsc}" />`,
    `<link rel="alternate" type="text/markdown" href="${escapeHtml(canonicalUrl)}.md" />`,
    `<meta name="description" content="${descEsc}" />`,
    `<link rel="canonical" href="${escapeHtml(canonicalUrl)}" />`,
    `<meta property="og:title" content="${titleFull}" />`,
    `<meta property="og:description" content="${descEsc}" />`,
    `<meta property="og:type" content="${kind === 'anime' ? 'video.episode' : 'book'}" />`,
    `<meta property="og:url" content="${escapeHtml(canonicalUrl)}" />`,
    `<meta property="og:site_name" content="Anime List" />`,
    `<meta property="og:image" content="${escapeHtml(ogImage)}" />`,
    `<meta name="twitter:card" content="summary_large_image" />`,
    `<meta name="twitter:title" content="${titleFull}" />`,
    `<meta name="twitter:description" content="${descEsc}" />`,
    `<meta name="twitter:image" content="${escapeHtml(ogImage)}" />`,
    `<script type="application/ld+json">${jsonLdStr}</script>`,
  ].join('\n    ');
}

// ── SSR summary ─────────────────────────────────────────────────────────

export function buildSsrSummary(entry: SeoEntry, kind: SeoKind): string {
  const pair = titlePair(kind, entry.id);
  const titleEsc = escapeHtml(entry.title);
  const synopsisEsc = escapeHtml(entry.synopsis || '');
  const kindLabel = kind === 'anime' ? 'Anime' : 'Manga';

  const facts: string[] = [];
  if (entry.type) facts.push(`<dt>Type</dt><dd>${escapeHtml(entry.type)}</dd>`);
  if (entry.score != null && entry.score > 0)
    facts.push(
      `<dt>Score</dt><dd>${entry.score} / 10${entry.scoredBy ? ` (${entry.scoredBy.toLocaleString()} votes)` : ''}</dd>`
    );
  if (entry.genres.length)
    facts.push(`<dt>Genres</dt><dd>${entry.genres.map(escapeHtml).join(', ')}</dd>`);
  if (entry.year) facts.push(`<dt>Year</dt><dd>${entry.year}</dd>`);
  if (entry.status) facts.push(`<dt>Status</dt><dd>${escapeHtml(entry.status)}</dd>`);
  if (kind === 'anime' && entry.episodes != null)
    facts.push(`<dt>Episodes</dt><dd>${entry.episodes}</dd>`);
  if (kind === 'manga' && entry.chapters != null)
    facts.push(`<dt>Chapters</dt><dd>${entry.chapters}</dd>`);

  return [
    '<article data-ssr aria-label="Title summary" style="max-width:64rem;margin:0 auto;padding:2rem 1.5rem;line-height:1.75;overflow-wrap:anywhere;">',
    `  <nav aria-label="Catalog"><a href="/">Anime List</a> · <a href="/catalog">Title catalog</a> · <a href="/${kind === 'anime' ? 'search' : 'manga'}">Search ${kind}</a></nav>`,
    '<style>article[data-ssr] h1{font-size:clamp(1.8rem,4vw,2.75rem);font-weight:600;letter-spacing:-.025em;line-height:1.25;margin:1.5rem 0}article[data-ssr] a{color:#a5b4fc;text-underline-offset:4px}article[data-ssr] p,article[data-ssr] dd{color:#a1a1aa}article[data-ssr] dl{display:grid;grid-template-columns:minmax(6rem,auto) 1fr;gap:.5rem 1.5rem}article[data-ssr] dd{margin:0}article[data-ssr] dt{font-weight:600}</style>',
    `  <h1>${titleEsc}</h1>`,
    `  <p><strong>${kindLabel}</strong> — discover, filter, and track on Anime List.</p>`,
    `  <p style="white-space:pre-line;">${synopsisEsc}</p>`,
    facts.length ? `  <dl>${facts.join('')}</dl>` : '',
    pair ? `  <p><a href="${pair.href}">${escapeHtml(pair.label)}</a></p>` : '',
    `  <p>Source: <a href="https://myanimelist.net/${kind}/${entry.id}">MyAnimeList ${kind} #${entry.id}</a>. Public catalog snapshot committed 12 February 2026; scores and availability may have changed. <a href="/${kind}/${entry.id}.md">Read as Markdown</a>.</p>`,
    '</article>',
  ]
    .filter(Boolean)
    .join('\n      ');
}

// ── Noindex head ────────────────────────────────────────────────────────

function buildNoindexHead(): string {
  return '<meta name="robots" content="noindex" />';
}

// ── Main rewrite ────────────────────────────────────────────────────────

const SEO_START = '<!-- seo:start -->';
const SEO_END = '<!-- seo:end -->';
const SSR_START = '<!-- ssr:start -->';
const SSR_END = '<!-- ssr:end -->';

export function rewriteShell(html: string, opts: RewriteOptions): string {
  const { origin, kind, entry } = opts;
  const canonicalUrl = `${origin}/${kind}/${entry.id}`;

  // Replace head block between seo markers
  const headBlock = buildHeadBlock(entry, kind, canonicalUrl);
  const headResult = html.replace(
    new RegExp(`${SEO_START}[\\s\\S]*?${SEO_END}`),
    () => `${SEO_START}\n    ${headBlock}\n    ${SEO_END}`
  );

  if (headResult === html) {
    throw new Error('seo:start/end markers not found in shell HTML');
  }

  // Replace SSR block between ssr markers
  const ssrBlock = buildSsrSummary(entry, kind);
  const ssrResult = headResult.replace(
    new RegExp(`${SSR_START}[\\s\\S]*?${SSR_END}`),
    () => `${SSR_START}\n      ${ssrBlock}\n      ${SSR_END}`
  );

  if (ssrResult === headResult) {
    throw new Error('ssr:start/end markers not found in shell HTML');
  }

  // Detail pages serve the hidden LCP shell ahead of the SSR summary; demote
  // its hero so the entry title is the page's single <h1> for crawlers.
  // Replace the skeleton before JS loads, so factual content is the first
  // visible detail view. React then mounts its normal interactive detail page.
  return ssrResult
    .replace(/<div id="boot-shell"[\s\S]*?(?=<!-- ssr:start -->)/, '')
    .replace(
      /<h1 id="lcp-shell-title"([^>]*)>([\s\S]*?)<\/h1>/,
      '<p id="lcp-shell-title"$1>$2</p>'
    );
}

export function rewriteShellNoindex(html: string): string {
  // Insert noindex meta into the seo block (replacing canonical)
  const noindex = buildNoindexHead();
  const result = html.replace(
    new RegExp(`${SEO_START}[\\s\\S]*?${SEO_END}`),
    `${SEO_START}\n    ${noindex}\n    ${SEO_END}`
  );

  if (result === html) {
    throw new Error('seo:start/end markers not found in shell HTML');
  }

  return result;
}
