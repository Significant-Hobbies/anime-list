// One optional signal per medium per document, including edits. Never buffer
// or replay a save when tracking is absent, disabled or unavailable.
type TitleStatusEvent = 'anime.status_saved' | 'manga.status_saved';
const attempted = new Set<TitleStatusEvent>();

export function trackTitleStatusSaved(event: TitleStatusEvent): void {
  if (attempted.has(event)) return;
  attempted.add(event);
  try {
    window.appHealth?.track(event);
  } catch {
    // Measurement must not change the outcome of a confirmed save.
  }
}
