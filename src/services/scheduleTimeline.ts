export interface EnrichedScheduleItem {
  mal_id: string;
  episodes_per_day: number;
  sort_order: number;
  episodes_watched: number;
  title: string;
  image?: string;
  episodes?: number;
  type?: string;
  score?: number;
  url?: string;
  watchStatus: string;
}

interface TimelineEntry {
  mal_id: string;
  title: string;
  image?: string;
  episodes_today: number;
  episode_range: [number, number];
  is_final_day: boolean;
}

export interface TimelineDay {
  day: number;
  date: string;
  entries: TimelineEntry[];
}

export interface TimelineWindow {
  offset: number;
  limit: number;
}

export function computeTimeline(
  items: EnrichedScheduleItem[],
  startDate: Date = new Date(),
  window?: TimelineWindow
): {
  timeline: TimelineDay[];
  stats: {
    total_episodes: number;
    total_days: number;
    start_date: string;
    finish_date: string;
  };
} {
  const timeline: TimelineDay[] = [];
  let currentDay = 0;
  let totalEpisodes = 0;

  for (const item of items) {
    const watched = item.episodes_watched;
    const totalEps = Math.max(0, (item.episodes ?? 0) - watched);
    if (totalEps === 0) continue;
    totalEpisodes += totalEps;
    const epd = item.episodes_per_day;
    const days = Math.max(0, Math.ceil(totalEps / epd));

    const firstDay = window ? Math.max(0, window.offset - currentDay) : 0;
    const endDay = window ? Math.min(days, window.offset - currentDay + window.limit) : days;
    for (let d = firstDay; d < endDay; d++) {
      const episodesThisDay = Math.min(epd, totalEps - d * epd);
      const startEp = watched + d * epd + 1;
      const endEp = startEp + episodesThisDay - 1;
      const date = new Date(startDate);
      const day = currentDay + d;
      date.setDate(date.getDate() + day);

      timeline.push({
        day,
        date: date.toISOString().split('T')[0],
        entries: [
          {
            mal_id: item.mal_id,
            title: item.title,
            image: item.image,
            episodes_today: episodesThisDay,
            episode_range: [startEp, endEp],
            is_final_day: d === days - 1,
          },
        ],
      });
    }
    currentDay += days;
  }

  const startDateStr = startDate.toISOString().split('T')[0];
  const finishDate = new Date(startDate);
  finishDate.setDate(finishDate.getDate() + Math.max(0, currentDay - 1));

  return {
    timeline,
    stats: {
      total_episodes: totalEpisodes,
      total_days: currentDay,
      start_date: startDateStr,
      finish_date: finishDate.toISOString().split('T')[0],
    },
  };
}
