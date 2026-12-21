import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, renderHook, waitFor } from '@testing-library/react';
import { useVideoProgress } from '../useVideoProgress';
import { useSessionRestore } from '../useSessionRestore';

const service = vi.hoisted(() => ({
  getVideoPosition: vi.fn(), saveVideoPosition: vi.fn(), markVideoCompleted: vi.fn(),
  getRestorePoint: vi.fn(), saveRestorePoint: vi.fn(), clearRestorePoint: vi.fn(),
}));
vi.mock('../../api/courseProgressService', () => ({ courseProgressService: service }));

let playback: ReturnType<typeof useVideoProgress>;
function Player({ learnerId = 'learner', enabled = true, completionThreshold = 0.9 }: {
  learnerId?: string | null; enabled?: boolean; completionThreshold?: number;
}) {
  playback = useVideoProgress(learnerId, 'course', 'lesson', { enabled, completionThreshold });
  return <video ref={playback.videoRef} data-testid="video" />;
}
function getVideo(view: ReturnType<typeof render>) {
  const video = view.getByTestId('video');
  if (!(video instanceof HTMLVideoElement)) throw new Error('Expected a native video element');
  return video;
}
function media(video: HTMLVideoElement, position: number, duration = 100, paused = true) {
  video.currentTime = position;
  Object.defineProperty(video, 'duration', { configurable: true, value: duration });
  Object.defineProperty(video, 'paused', { configurable: true, value: paused });
}
const restore = { courseId: 'course', lastModuleIndex: 1, lastLessonIndex: 2, lastLessonId: 'lesson',
  lastVideoPosition: 42, progress: 30, lastAccessed: null, courseTitle: 'Course' };
beforeEach(() => {
  vi.resetAllMocks();
  service.getVideoPosition.mockResolvedValue(null);
  service.getRestorePoint.mockResolvedValue(null);
  service.saveVideoPosition.mockResolvedValue({ success: true });
  service.markVideoCompleted.mockResolvedValue({ success: true });
  service.saveRestorePoint.mockResolvedValue({ success: true });
  service.clearRestorePoint.mockResolvedValue({ success: true });
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

it('does not load or persist for disabled or missing learner identities', async () => {
  for (const props of [{ enabled: false }, { learnerId: null }]) {
    const view = render(<Player {...props} />);
    const video = getVideo(view);
    media(video, 99);
    fireEvent.timeUpdate(video); fireEvent.ended(video); fireEvent.pause(video);
    act(() => playback.saveImmediately());
    await act(async () => {});
    expect(playback.isLoading).toBe(false);
    Object.values(service).forEach(method => expect(method).not.toHaveBeenCalled());
    view.unmount();
  }
  const { result } = renderHook(() => useSessionRestore(undefined, null));
  await act(async () => { await result.current.saveRestorePoint(0, 0, 'lesson'); });
  expect(result.current.isLoading).toBe(false);
  Object.values(service).forEach(method => expect(method).not.toHaveBeenCalled());
});

it('restores buffered video position and saves native pause/seek events with canonical arguments', async () => {
  service.getVideoPosition.mockResolvedValue({ video_position_seconds: 42, video_completed: false });
  const view = render(<Player />);
  const video = getVideo(view);
  await waitFor(() => expect(playback.isLoading).toBe(false));
  media(video, 0, 120.8);
  fireEvent.loadedMetadata(video);
  expect(video.currentTime).toBe(40);
  expect(playback.duration).toBe(120.8);
  act(() => playback.seekTo(55.9));
  fireEvent.seeked(video);
  await waitFor(() => expect(service.saveVideoPosition).toHaveBeenCalledWith('learner', 'course', 'lesson', 55, 120));
  media(video, 60.8, 120.8);
  fireEvent.pause(video);
  await waitFor(() => expect(service.saveVideoPosition).toHaveBeenLastCalledWith('learner', 'course', 'lesson', 60, 120));
  expect(service.markVideoCompleted).not.toHaveBeenCalled();
});

it('keeps the configured completion threshold and removes listeners on unmount', async () => {
  const view = render(<Player completionThreshold={0.8} />);
  const video = getVideo(view);
  await waitFor(() => expect(playback.isLoading).toBe(false));
  media(video, 79);
  fireEvent.loadedMetadata(video);
  fireEvent.timeUpdate(video);
  expect(service.markVideoCompleted).not.toHaveBeenCalled();
  media(video, 80);
  fireEvent.timeUpdate(video);
  expect(playback.progressPercent).toBe(80);
  expect(playback.isCompleted).toBe(true);
  expect(service.markVideoCompleted).toHaveBeenCalledWith('learner', 'course', 'lesson');
  fireEvent.ended(video);
  expect(service.markVideoCompleted).toHaveBeenCalledTimes(2);
  view.unmount();
  fireEvent.ended(video); fireEvent.pause(video);
  expect(service.markVideoCompleted).toHaveBeenCalledTimes(2);
  expect(service.saveVideoPosition).not.toHaveBeenCalled();
});

it('keeps the default save interval and clears pending playback saves on unmount', async () => {
  vi.useFakeTimers();
  const view = render(<Player />);
  const video = getVideo(view);
  await act(async () => {});
  media(video, 10, 100, false);
  fireEvent.timeUpdate(video);
  await act(async () => { await vi.advanceTimersByTimeAsync(4999); });
  expect(service.saveVideoPosition).not.toHaveBeenCalled();
  await act(async () => { await vi.advanceTimersByTimeAsync(1); });
  expect(service.saveVideoPosition).toHaveBeenCalledWith('learner', 'course', 'lesson', 10, 100);
  media(video, 20, 100, false); fireEvent.timeUpdate(video);
  view.unmount();
  await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
  expect(service.saveVideoPosition).toHaveBeenCalledTimes(1);
});

it.each([
  { progress: 0, modal: false, auto: false },
  { progress: 1, modal: true, auto: false },
  { progress: 94, modal: true, auto: false },
  { progress: 95, modal: false, auto: true },
  { progress: 100, modal: false, auto: false },
])('preserves restore boundary behavior at $progress percent', async ({ progress, modal, auto }) => {
  service.getRestorePoint.mockResolvedValue({ ...restore, progress });
  const { result } = renderHook(() => useSessionRestore('learner', 'course'));
  await waitFor(() => expect(result.current.isLoading).toBe(false));
  expect(result.current.showRestoreModal).toBe(modal);
  expect(result.current.shouldAutoRestore).toBe(auto);
});

it('honors restore options and preserves save, restore, dismiss and successful clear contracts', async () => {
  service.getRestorePoint.mockResolvedValue({ ...restore, progress: 30 });
  const { result } = renderHook(() => useSessionRestore('learner', 'course', { minProgressForRestore: 20, autoRestoreThreshold: 40 }));
  await waitFor(() => expect(result.current.showRestoreModal).toBe(true));
  let selected;
  act(() => { selected = result.current.handleRestore(); });
  expect(selected).toEqual(restore);
  expect(result.current.showRestoreModal).toBe(false);
  act(() => result.current.dismissModal());
  await act(async () => { await result.current.saveRestorePoint(2, 3, 'next'); });
  expect(service.saveRestorePoint).toHaveBeenCalledWith('learner', 'course', 2, 3, 'next', 0);
  await act(async () => { await result.current.handleStartFresh(); });
  expect(service.clearRestorePoint).toHaveBeenCalledWith('learner', 'course');
  expect(result.current.restorePoint).toBeNull();
  expect(result.current.shouldAutoRestore).toBe(false);
});

it('formats elapsed time using the existing date and plural boundaries', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-01-10T12:00:00Z'));
  for (const [milliseconds, expected] of [[30000, 'Just now'], [60000, '1 minute ago'],
    [120000, '2 minutes ago'], [3600000, '1 hour ago'], [86400000, '1 day ago']] as const) {
    service.getRestorePoint.mockResolvedValue({ ...restore, lastAccessed: new Date(Date.now() - milliseconds).toISOString() });
    const { result, unmount } = renderHook(() => useSessionRestore('learner', 'course'));
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.getLastAccessedText()).toBe(expected);
    unmount();
  }
});
