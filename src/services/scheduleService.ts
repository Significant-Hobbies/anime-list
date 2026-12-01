import { getSchedule, upsertScheduleItems } from '../db/schedule';
import { computeTimeline, type TimelineWindow } from './scheduleTimeline';

export async function buildScheduleTimelineResponse(userId: string, window?: TimelineWindow) {
  const items = await getSchedule(userId);
  const { timeline, stats } = computeTimeline(items, undefined, window);
  return { items, timeline, stats };
}

export async function addScheduleItems(userId: string, malIds: string[], episodesPerDay: number) {
  await upsertScheduleItems(
    userId,
    malIds.map((id) => ({ malId: id, episodesPerDay: episodesPerDay }))
  );
}
