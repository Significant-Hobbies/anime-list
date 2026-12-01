import { z } from 'zod';
import { getSchedule } from '../db/schedule';
import { buildScheduleTimelineResponse } from '../services/scheduleService';
import { defineTool } from './tool';

const episode = z.object({
  mal_id: z.string(),
  title: z.string(),
  episodes_today: z.number().int(),
  episode_range: z.tuple([z.number().int(), z.number().int()]),
  is_final_day: z.boolean(),
});

export const getScheduleItems = defineTool({
  name: 'get_schedule_items',
  access: 'read',
  description:
    'Read the anime in your viewing plan, in plan order, including titles whose episode counts are unknown. Follow nextOffset for more entries.',
  example: { limit: 20, offset: 0 },
  input: z.object({
    limit: z.number().int().min(1).max(50).default(20),
    offset: z.number().int().min(0).default(0),
  }),
  output: z.object({
    items: z.array(
      z.object({
        mal_id: z.string(),
        title: z.string(),
        episodes_per_day: z.number().int(),
        episodes_watched: z.number().int(),
        episodes: z.number().int().optional(),
        watchStatus: z.string(),
      })
    ),
    total: z.number().int(),
    nextOffset: z.number().int().nullable(),
  }),
  async run({ limit, offset }, { userId }) {
    const schedule = await getSchedule(userId);
    const items = schedule.slice(offset, offset + limit);
    const nextOffset = offset + items.length;
    return {
      items,
      total: schedule.length,
      nextOffset: nextOffset < schedule.length ? nextOffset : null,
    };
  },
});

export const getScheduleTimeline = defineTool({
  name: 'get_schedule_timeline',
  access: 'read',
  description:
    'Read your anime viewing schedule, including upcoming episode ranges and total pacing. Follow nextOffset for more days. Requires a connected Anime List account.',
  example: { limit: 14, offset: 0 },
  input: z.object({
    limit: z.number().int().min(1).max(30).default(14),
    offset: z.number().int().min(0).default(0),
  }),
  output: z.object({
    timeline: z.array(
      z.object({
        day: z.number().int(),
        date: z.string(),
        entries: z.array(episode),
      })
    ),
    stats: z.object({
      total_episodes: z.number().int(),
      total_days: z.number().int(),
      start_date: z.string(),
      finish_date: z.string(),
    }),
    nextOffset: z.number().int().nullable(),
  }),
  async run({ limit, offset }, { userId }) {
    const { timeline, stats } = await buildScheduleTimelineResponse(userId, { limit, offset });
    const nextOffset = offset + timeline.length;
    return {
      timeline,
      stats,
      nextOffset: nextOffset < stats.total_days ? nextOffset : null,
    };
  },
});
