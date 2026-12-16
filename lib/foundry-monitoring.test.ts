import { afterEach, expect, it, vi } from 'vitest';

const init = vi.fn();
const capture = vi.fn();
const sdk = vi.fn(() => ({ default: { init, capture } }));
let cleanup: (() => void) | undefined;

async function start() {
  vi.doMock('posthog-js', sdk);
  const monitoring = await import('./foundry-monitoring');
  const analytics = await import('./analytics');
  cleanup = monitoring.installBrowserMonitoring();
  analytics.trackPageView();
  await vi.dynamicImportSettled();
  return { ...monitoring, ...analytics };
}

afterEach(() => {
  cleanup?.();
  vi.doUnmock('posthog-js');
  vi.resetModules();
  vi.resetAllMocks();
});

it('settles startup, manual crash and tracking when the import is blocked', async () => {
  sdk.mockImplementationOnce(() => {
    throw new Error('blocked');
  });
  const { capturePageCrash, trackEvent } = await start();
  await expect(capturePageCrash(new Error('example'), 'manual')).resolves.toBeUndefined();
  window.dispatchEvent(new Event('unhandledrejection'));
  trackEvent('example');
  await vi.dynamicImportSettled();
  expect(sdk).toHaveBeenCalledOnce();
  expect(init).not.toHaveBeenCalled();
  expect(capture).not.toHaveBeenCalled();
});

it('does not retry a failing init from subsequent global errors', async () => {
  init.mockImplementation(() => {
    throw new Error('initialization failed');
  });
  const { capturePageCrash } = await start();
  window.dispatchEvent(new ErrorEvent('error', { message: 'test' }));
  await capturePageCrash('example', 'manual');
  expect(init).toHaveBeenCalledOnce();
  expect(capture).not.toHaveBeenCalled();
});

it('contains synchronous and rejected SDK calls without recursively reporting them', async () => {
  capture
    .mockImplementationOnce(() => {
      throw new Error('capture threw');
    })
    .mockRejectedValueOnce(new Error('capture rejected'));
  const { capturePageCrash } = await start();
  await expect(capturePageCrash('example', 'manual')).resolves.toBeUndefined();
  expect(capture).toHaveBeenCalledTimes(2);
});

it('initializes once and still sends each real event once after a listener remount', async () => {
  const { installBrowserMonitoring, trackCoreAction } = await start();
  cleanup?.();
  cleanup = installBrowserMonitoring();
  trackCoreAction('anime_search');
  window.dispatchEvent(new ErrorEvent('error', { message: 'test' }));
  cleanup();
  window.dispatchEvent(new ErrorEvent('error', { message: 'after cleanup' }));
  await vi.dynamicImportSettled();
  expect(init).toHaveBeenCalledOnce();
  expect(capture.mock.calls).toEqual([
    ['page_view', { project_id: 'anime_list' }],
    ['core_action', { project_id: 'anime_list', action: 'anime_search' }],
    [
      'foundry_page_crash',
      expect.objectContaining({
        source: 'window_error',
        message: 'test',
        project_id: 'anime_list',
      }),
    ],
  ]);
});
