import { z } from 'zod';
import { buildScheduleTimelineResponse } from '../services/scheduleService';
import { defineTool } from './tool';

const episode = z.object({
  mal_id: z.string(),
  title: z.string(),
  episodes_today: z.number().int(),
  episode_range: z.tuple([z.number().int(), z.number().int()]),
  is_final_day: z.boolean(),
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
