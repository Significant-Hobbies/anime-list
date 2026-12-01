import type { AssistantDefinition } from './register';
import { discoveryTools } from './discoveryTools';
import { franchiseTools } from './franchiseTools';
import { libraryTools } from './libraryTools';
import { getScheduleItems, getScheduleTimeline } from './scheduleTools';

export const assistantTools: AssistantDefinition[] = [
  ...libraryTools,
  getScheduleItems,
  getScheduleTimeline,
  ...franchiseTools,
  ...discoveryTools,
];
