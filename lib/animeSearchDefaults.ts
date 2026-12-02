import type { SearchFilter } from './types';

export const DEFAULT_ANIME_PAGE_SIZE = 40;
export const DEFAULT_ANIME_MIN_MEMBERS = 100_000;
export const DEFAULT_ANIME_AIRING_WEEKS = 12;
export const DEFAULT_ANIME_MIN_SCORE = 7;
export const DEFAULT_ANIME_MIN_YEAR = 2020;

export const DEFAULT_ANIME_SCORE_FILTER: SearchFilter = {
  field: 'score',
  action: 'GREATER_THAN_OR_EQUALS',
  value: DEFAULT_ANIME_MIN_SCORE,
};

export const DEFAULT_ANIME_MEMBERS_FILTER: SearchFilter = {
  field: 'members',
  action: 'GREATER_THAN_OR_EQUALS',
  value: DEFAULT_ANIME_MIN_MEMBERS,
};

export const DEFAULT_ANIME_ADVANCED_FILTERS: SearchFilter[] = [
  DEFAULT_ANIME_SCORE_FILTER,
  { field: 'year', action: 'GREATER_THAN_OR_EQUALS', value: DEFAULT_ANIME_MIN_YEAR },
];

const DEFAULT_HIDDEN_TAGS = [
  ['Done', 'completed'],
  ['Delaying', 'deferred', 'on-hold'],
  ['Dropped', 'avoiding'],
] as const;

export function defaultAnimeHiddenTags(tags: { tag: string }[]): string[] {
  return DEFAULT_HIDDEN_TAGS.flatMap(([name, ...aliases]) => {
    const matches = tags.filter(({ tag }) =>
      [name.toLowerCase(), ...aliases].includes(tag.trim().toLowerCase())
    );
    return matches.length ? matches.map(({ tag }) => tag) : [name];
  });
}

export function animeWatchTagsToWarm(tags: { tag: string }[]): string[] {
  return DEFAULT_HIDDEN_TAGS.slice(0, 2).map(([name, ...aliases]) => {
    const sameName = tags.find(({ tag }) => tag.trim().toLowerCase() === name.toLowerCase());
    return (
      sameName?.tag ??
      tags.find(({ tag }) => aliases.some((alias) => alias === tag.trim().toLowerCase()))?.tag ??
      name
    );
  });
}
