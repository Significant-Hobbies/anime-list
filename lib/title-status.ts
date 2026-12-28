// One optional signal per medium per document, including edits. Never buffer
// or replay a save when tracking is absent, disabled or unavailable.
type TitleStatusEvent = 'anime.status_saved' | 'manga.status_saved';
const attempted = new Set<TitleStatusEvent>();

// Match the completion tags used by the library_details triggers, including
// custom case variants. Switching between two completion tags is an edit.
function completed(status: string | null) {
  return /^(done|completed)$/i.test(status?.trim() ?? '');
}

export function trackTitleStatusSaved(
  event: TitleStatusEvent,
  transition?: { previous: string | null; next: string }
): void {
  if (attempted.has(event)) return;
  attempted.add(event);
  try {
    const completion =
      event === 'anime.status_saved' &&
      transition &&
      !completed(transition.previous) &&
      completed(transition.next);
    if (completion) {
      const url = new URL(window.location.href);
      if (
        url.origin !== 'https://anime.significanthobbies.com' ||
        !/^[/]anime[/][0-9]+[/]?$/.test(url.pathname) ||
        url.searchParams.has('fleet_qa') ||
        url.searchParams.has('fleet_internal') ||
        navigator.webdriver ||
        /headless|bot|crawl|spider|lighthouse|phantom|webpagetest/i.test(navigator.userAgent)
      )
        return;
    }
    window.appHealth?.track(completion ? 'anime.completed' : event);
  } catch {
    // Measurement must not change the outcome of a confirmed save.
  }
}
