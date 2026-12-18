// Only link editions confirmed in both public catalogs. IDs are scoped to the medium.
const pairs = [
  [5114, 'Fullmetal Alchemist: Brotherhood', 25, 'Fullmetal Alchemist'],
  [33, 'Kenpuu Denki Berserk', 2, 'Berserk'],
  [1535, 'Death Note', 21, 'Death Note'],
  [16498, 'Shingeki no Kyojin', 23390, 'Shingeki no Kyojin'],
] as const;

export function titlePair(kind: string, id: number) {
  for (const [anime, show, manga, book] of pairs) {
    if (kind === 'anime' && anime === id)
      return { href: `/manga/${manga}`, label: `Manga · ${book}` };
    if (kind === 'manga' && manga === id)
      return { href: `/anime/${anime}`, label: `Anime · ${show}` };
  }
  return null;
}
