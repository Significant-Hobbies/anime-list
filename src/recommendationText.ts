import type { AnimeItem } from './types/anime';

const titleStops = new Set(
  'the with for and wa ga wo ni no de kara anime animation season part series movie film ova ona special new second third fourth episode final gekijouban hen'.split(
    ' '
  )
);
const synopsisStops = new Set([
  ...titleStops,
  ...'been but she her him his who which that when this its their they them what one two how has had have can could would will where there from all are was were become becomes now also then into only after before about during however while not out over more other first last time turns life story world years through source written mal rewrite'.split(
    ' '
  ),
]);

type Words = Map<string, number>;
type Channel = 'title' | 'synopsis';

function words(text: string, limit: number, stopWords: Set<string>): Words {
  const counts: Words = new Map();
  const normalized = text.toLowerCase().normalize('NFKD').replace(/\p{M}/gu, '');
  let kept = 0;
  for (const match of normalized.matchAll(/\p{L}{3,}/gu)) {
    const word = match[0];
    if (stopWords.has(word)) continue;
    counts.set(word, (counts.get(word) ?? 0) + 1);
    if (++kept === limit) break;
  }
  return counts;
}

type Sample = Pick<AnimeItem, 'title' | 'title_english' | 'synopsis'>;
function titleWords(anime: Sample) {
  const title = anime.title_english ? `${anime.title} ${anime.title_english}` : anime.title;
  return words(title, 40, titleStops);
}

function synopsisWords(anime: Sample) {
  const text = (anime.synopsis ?? '').split(/\[Written by|\(Source:/u, 1)[0];
  return words(text.slice(0, 3_000), 120, synopsisStops);
}

function vector(counts: Words, frequencies: Words, sampleSize: number): Words {
  const weights: Words = new Map();
  let squared = 0;
  for (const [word, count] of counts) {
    const idf = 1 + Math.log((sampleSize + 1) / ((frequencies.get(word) ?? 0) + 1));
    const weight = (1 + Math.log(count)) * idf;
    weights.set(word, weight);
    squared += weight * weight;
  }
  const norm = Math.sqrt(squared);
  for (const [word, weight] of weights) weights.set(word, weight / norm);
  return weights;
}

const tokenize = { title: titleWords, synopsis: synopsisWords };
export const SAMPLE_SIZE = 128;
const HISTORY_SAMPLE_SIZE = 700;

export function createRecommendationText(catalog: readonly Sample[]) {
  const sampleSize = Math.min(catalog.length, SAMPLE_SIZE);
  const frequencies = { title: new Map<string, number>(), synopsis: new Map<string, number>() };
  for (let i = 0; i < sampleSize; i++) {
    const anime = catalog[Math.floor((i * catalog.length) / sampleSize)];
    for (const channel of ['title', 'synopsis'] as const) {
      for (const word of tokenize[channel](anime).keys()) {
        const counts = frequencies[channel];
        counts.set(word, (counts.get(word) ?? 0) + 1);
      }
    }
  }

  // Shared across requests for this catalog only. The cache holds public text.
  const cache = new Map<number, Record<Channel, Words>>();
  function vectors(anime: AnimeItem) {
    let result = cache.get(anime.mal_id);
    if (!result) {
      result = {
        title: vector(titleWords(anime), frequencies.title, sampleSize),
        synopsis: vector(synopsisWords(anime), frequencies.synopsis, sampleSize),
      };
      // Broad searches over time can touch many titles. Keep the cache bounded.
      if (cache.size < 1_600) cache.set(anime.mal_id, result);
    }
    return result;
  }

  return (engaged: readonly AnimeItem[]) => {
    // Keep text work bounded for large libraries. Genre and theme counts
    // still use the full history.
    const size = Math.min(engaged.length, HISTORY_SAMPLE_SIZE);
    const trained = Array.from({ length: size }, (_, i) =>
      vectors(engaged[Math.floor((i * engaged.length) / size)])
    );
    const titles = textSimilarity(trained.map(({ title }) => title));
    const synopses = textSimilarity(trained.map(({ synopsis }) => synopsis));
    return (anime: AnimeItem) => {
      const { title, synopsis } = vectors(anime);
      const [bestTitle] = titles(title);
      const bestSynopses = synopses(synopsis);
      return 0.14 * Math.max(0, 2 * bestTitle - 1) + 0.15 * bestSynopses.reduce((a, b) => a + b);
    };
  };
}

type Posting = { index: number; weight: number };

function textSimilarity(documents: Words[]) {
  const postings = new Map<string, Posting[]>();
  for (const [index, doc] of documents.entries()) {
    for (const [word, weight] of doc) {
      const posting = { index, weight };
      const entries = postings.get(word);
      if (entries) entries.push(posting);
      else postings.set(word, [posting]);
    }
  }
  const totals = new Float32Array(documents.length);
  return (query: Words): [number, number, number] => {
    totals.fill(0);
    for (const [word, weight] of query) {
      const entries = postings.get(word);
      if (!entries) continue;
      for (const entry of entries) totals[entry.index] += weight * entry.weight;
    }
    let first = 0;
    let second = 0;
    let third = 0;
    for (const score of totals) {
      if (score >= first) [first, second, third] = [score, first, second];
      else if (score >= second) [second, third] = [score, second];
      else if (score > third) third = score;
    }
    return [first, second, third];
  };
}
