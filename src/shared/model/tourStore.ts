import { create } from 'zustand';
import { useShallow } from 'zustand/react/shallow';
import { immer } from 'zustand/middleware/immer';

import { getLogger } from '@/shared/config/logging';
import { apiGet, apiPatch } from '@/shared/api/apiClient';
import {
  isTourUnseen,
  mergeTourProgress,
  normalizeTourProgress,
  type TourProgressMap,
} from '../../../shared/contracts/tour-progress';

const logger = getLogger('tour-store');

// Types (from TourProvider)
export type TourKey =
  // Legacy keys (kept for backward compatibility)
  | 'dashboard'
  | 'assessment_test'
  | 'assessment_result'
  | 'assessment_result_after12'
  | 'assessment_result_generic'
  // Modern keys
  | 'learner_dashboard'
  | 'learner_assessment'
  | 'learner_learning'
  | 'learner_profile'
  | 'assessment_result_12'
  | 'educator_dashboard'
  | 'admin_dashboard';

/** Per-tour progress. `startedAt` marks a tour as seen so it does not auto-start again. */
export type TourProgress = TourProgressMap;

export interface TourState {
  isRunning: boolean;
  stepIndex: number;
  tourKey: TourKey | null;
  progress: TourProgress;
}

interface TourStore {
  // State
  state: TourState;
  loading: boolean;
  initialized: boolean;
  loadedForLearnerId: string | null;
  isTourRunning: boolean;
  activeTourKey: TourKey | null;

  // Actions
  startTour: (tourKey: TourKey) => boolean;
  completeTour: (tourKey: TourKey) => Promise<void>;
  skipTour: (tourKey: TourKey) => Promise<void>;
  updateProgress: (progress: Partial<TourProgress>) => Promise<void>;
  goToStep: (stepIndex: number) => void;
  nextStep: () => void;
  previousStep: () => void;
  stopTour: () => void;

  // Checkers
  isEligible: (tourKey: TourKey) => boolean;
  isCompleted: (tourKey: TourKey) => boolean;
  isSkipped: (tourKey: TourKey) => boolean;

  // Loading & sync
  setLoading: (loading: boolean) => void;
  setInitialized: (initialized: boolean) => void;
  setLoadedForLearnerId: (learnerId: string | null) => void;
  loadTourProgress: (learnerId: string) => Promise<void>;
  saveTourProgress: (progress: TourProgress, learnerId?: string) => Promise<void>;

  // Reset
  reset: () => void;
  clearAllProgress: () => Promise<void>;
}

// ─── Persistence ─────────────────────────────────────────────────────────────
// Source of truth: learners.tour_progress via /api/learners/tour-progress.
// localStorage keeps a per-user copy so the state is right before the server
// answers and when it is unreachable. Merges never turn a seen tour back to unseen.

/** Old single key shared by every user of a browser. Removed on load, never read. */
const LEGACY_STORAGE_KEY = 'rareminds_tour_progress';
const storageKey = (userId: string) => `${LEGACY_STORAGE_KEY}:${userId}`;
const SERVER_READ_TIMEOUT_MS = 5000;
const TOUR_PROGRESS_PATH = '/learners/tour-progress';

const readLocalProgress = (userId: string): TourProgress => {
  try {
    const saved = localStorage.getItem(storageKey(userId));
    return saved ? normalizeTourProgress(JSON.parse(saved)) : {};
  } catch {
    return {};
  }
};

const writeLocalProgress = (userId: string, progress: TourProgress) => {
  try {
    localStorage.setItem(storageKey(userId), JSON.stringify(progress));
  } catch (error) {
    logger.warn('Tour progress could not be cached locally', { error: String(error) });
  }
};

const removeLegacyProgress = () => {
  try { localStorage.removeItem(LEGACY_STORAGE_KEY); } catch { /* storage unavailable */ }
};

type ServerProgress = { stored: boolean; progress: TourProgress };

/** null = server unreachable or failed; stored=false = account has no learner profile. */
const readServerProgress = async (): Promise<ServerProgress | null> => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), SERVER_READ_TIMEOUT_MS);
  try {
    const body = await apiGet<{ data?: { stored?: unknown; progress?: unknown } }>(TOUR_PROGRESS_PATH, { signal: controller.signal });
    return { stored: body?.data?.stored === true, progress: normalizeTourProgress(body?.data?.progress) };
  } catch (error) {
    logger.warn('Tour progress could not be loaded from the server', { error: String(error) });
    return null;
  } finally {
    clearTimeout(timer);
  }
};

// Server writes run one at a time. The endpoint does read-merge-write, so two
// overlapping PATCHes (e.g. "started" then "skipped") could otherwise lose one.
let writeQueue: Promise<void> = Promise.resolve();
const writeServerProgress = (progress: TourProgress): Promise<void> => {
  writeQueue = writeQueue.then(async () => {
    try {
      await apiPatch(TOUR_PROGRESS_PATH, { progress });
    } catch (error) {
      logger.warn('Tour progress could not be saved to the server', { error: String(error) });
    }
  });
  return writeQueue;
};

/** Whether the signed-in account stores tours server-side (null = unknown). */
let serverBacked: boolean | null = null;
/** Increments on every load/reset so a slow response for a previous user is ignored. */
let loadGeneration = 0;

const isEligibleForTour = (tourKey: TourKey, progress: TourProgress): boolean => isTourUnseen(progress, tourKey);

// Scroll lock helpers
const lockScroll = () => {
  document.body.style.overflow = 'hidden';
  document.documentElement.style.overflow = 'hidden';
};

const forceUnlockScroll = () => {
  document.body.style.overflow = '';
  document.documentElement.style.overflow = '';
  document.body.style.position = '';
  document.body.style.width = '';
  document.body.style.top = '';
};

const initialState: TourState = {
  isRunning: false,
  stepIndex: 0,
  tourKey: null,
  progress: {},
};

export const useTourStore = create<TourStore>()(
  immer((set, get) => ({
    // Initial state
    state: { ...initialState },
    loading: true,
    initialized: false,
    loadedForLearnerId: null,
    isTourRunning: false,
    activeTourKey: null,

    // Start tour
    startTour: (tourKey) => {
      const { loading, state, isTourRunning, activeTourKey } = get();

      // Don't start if still loading
      if (loading) {
        return false;
      }

      // Don't start if not eligible
      if (!isEligibleForTour(tourKey, state.progress)) {
        return false;
      }

      // Don't start if another tour is running
      if (isTourRunning && activeTourKey !== tourKey) {
        return false;
      }

      // Don't start if same tour is already running
      if (isTourRunning && activeTourKey === tourKey) {
        return false;
      }

      set((store) => {
        store.state.isRunning = true;
        store.state.stepIndex = 0;
        store.state.tourKey = tourKey;
        store.isTourRunning = true;
        store.activeTourKey = tourKey;
      });

      // Mark the tour as seen as soon as it starts, so leaving mid-tour does not
      // relaunch it on the next login. Finish/Skip still record their outcome.
      const { loadedForLearnerId, saveTourProgress } = get();
      if (!state.progress[tourKey]?.startedAt) {
        void saveTourProgress(
          mergeTourProgress(state.progress, { [tourKey]: { completed: false, startedAt: new Date().toISOString() } }),
          loadedForLearnerId || undefined,
        );
      }

      // Lock scroll
      lockScroll();
      return true;
    },

    // Complete tour
    completeTour: async (tourKey) => {
      const { state, saveTourProgress, loadedForLearnerId } = get();

      const updatedProgress = mergeTourProgress(state.progress, {
        [tourKey]: { completed: true, completedAt: new Date().toISOString() },
      });

      await saveTourProgress(updatedProgress, loadedForLearnerId || undefined);

      // Stop tour
      set((store) => {
        store.activeTourKey = null;
        store.isTourRunning = false;
        store.state.isRunning = false;
        store.state.stepIndex = 0;
        store.state.tourKey = null;
      });

      forceUnlockScroll();
    },

    // Skip tour
    skipTour: async (tourKey) => {
      const { state, saveTourProgress, loadedForLearnerId } = get();

      const updatedProgress = mergeTourProgress(state.progress, {
        [tourKey]: { completed: true, skipped: true, skippedAt: new Date().toISOString() },
      });

      await saveTourProgress(updatedProgress, loadedForLearnerId || undefined);

      // Stop tour
      set((store) => {
        store.activeTourKey = null;
        store.isTourRunning = false;
        store.state.isRunning = false;
        store.state.stepIndex = 0;
        store.state.tourKey = null;
      });

      forceUnlockScroll();
    },

    // Update progress
    updateProgress: async (progressUpdate) => {
      const { state, saveTourProgress, loadedForLearnerId } = get();
      const updatedProgress = mergeTourProgress(state.progress, progressUpdate as TourProgress);
      await saveTourProgress(updatedProgress, loadedForLearnerId || undefined);
    },

    // Navigation
    goToStep: (stepIndex) => {
      set((store) => {
        store.state.stepIndex = Math.max(0, stepIndex);
      });
    },

    nextStep: () => {
      set((store) => {
        store.state.stepIndex += 1;
      });
    },

    previousStep: () => {
      set((store) => {
        if (store.state.stepIndex > 0) {
          store.state.stepIndex -= 1;
        }
      });
    },

    // Stop tour
    stopTour: () => {
      set((store) => {
        store.activeTourKey = null;
        store.isTourRunning = false;
        store.state.isRunning = false;
        store.state.stepIndex = 0;
        store.state.tourKey = null;
      });
      forceUnlockScroll();
    },

    // Checkers
    isEligible: (tourKey) => {
      const { loading, state } = get();
      if (loading) return false;
      return isEligibleForTour(tourKey, state.progress);
    },

    isCompleted: (tourKey) => {
      return !!get().state.progress[tourKey]?.completed;
    },

    isSkipped: (tourKey) => {
      return !!get().state.progress[tourKey]?.skipped;
    },

    // Setters
    setLoading: (loading) => {
      set((store) => {
        store.loading = loading;
      });
    },

    setInitialized: (initialized) => {
      set((store) => {
        store.initialized = initialized;
      });
    },

    setLoadedForLearnerId: (learnerId) => {
      set((store) => {
        store.loadedForLearnerId = learnerId;
      });
    },

    // Load tour progress (learnerId is the signed-in user's id)
    loadTourProgress: async (learnerId) => {
      const { loadedForLearnerId, initialized } = get();

      // Don't load if already loaded for this user
      if (loadedForLearnerId === learnerId && initialized) {
        return;
      }

      const generation = ++loadGeneration;
      serverBacked = null;
      set((store) => {
        store.loading = true;
        store.loadedForLearnerId = learnerId;
      });

      removeLegacyProgress();
      const local = readLocalProgress(learnerId);
      // Stay in loading until the server answers (or times out): on a new device
      // the local copy is empty, and starting from it would relaunch seen tours.
      const server = await readServerProgress();
      if (generation !== loadGeneration) return; // user changed or store reset meanwhile

      const progress = server ? mergeTourProgress(server.progress, local) : local;
      serverBacked = server ? server.stored : null;
      writeLocalProgress(learnerId, progress);
      set((store) => {
        store.state.progress = progress;
        store.loading = false;
        store.initialized = true;
      });

      // Upload anything only this browser knew about (e.g. tours seen before this sync existed).
      if (server?.stored && JSON.stringify(progress) !== JSON.stringify(server.progress)) {
        void writeServerProgress(progress);
      }
    },

    // Save tour progress: local copy and state first, then the server in the background.
    saveTourProgress: async (progress, learnerId) => {
      const userId = learnerId ?? get().loadedForLearnerId;
      set((store) => {
        store.state.progress = progress;
      });
      if (!userId) return;
      writeLocalProgress(userId, progress);
      // Background: the tour UI must not wait on the network.
      if (serverBacked !== false) void writeServerProgress(progress);
    },

    // Reset
    reset: () => {
      loadGeneration++;
      serverBacked = null;
      set((store) => {
        store.state = { ...initialState };
        store.loading = true;
        store.initialized = false;
        store.loadedForLearnerId = null;
        store.isTourRunning = false;
        store.activeTourKey = null;
      });
      forceUnlockScroll();
    },

    // Clear progress in this browser only. Server progress is merge-only by design
    // (seen tours never revert), so this does not re-enable tours on other devices.
    clearAllProgress: async () => {
      const { loadedForLearnerId } = get();
      if (loadedForLearnerId) writeLocalProgress(loadedForLearnerId, {});
      set((store) => {
        store.state.progress = {};
      });
    },
  }))
);

// Convenience hooks
export const useTourState = () => useTourStore((state) => state.state);
export const useTourLoading = () => useTourStore((state) => state.loading);
export const useIsTourRunning = () => useTourStore((state) => state.isTourRunning);
export const useActiveTourKey = () => useTourStore((state) => state.activeTourKey);
export const useTourProgress = () => useTourStore((state) => state.state.progress);

export const useTourActions = () =>
  useTourStore(useShallow((state) => ({
    startTour: state.startTour,
    completeTour: state.completeTour,
    skipTour: state.skipTour,
    stopTour: state.stopTour,
    nextStep: state.nextStep,
    previousStep: state.previousStep,
    goToStep: state.goToStep,
  })));

export const useTourEligibility = (tourKey: TourKey) =>
  useTourStore(useShallow((state) => ({
    isEligible: state.isEligible(tourKey),
    isCompleted: state.isCompleted(tourKey),
    isSkipped: state.isSkipped(tourKey),
  })));

// Combined convenience hook
export const useTour = () => {
  const state = useTourState();
  const loading = useTourLoading();
  const isTourRunning = useIsTourRunning();
  const activeTourKey = useActiveTourKey();
  const progress = useTourProgress();
  const tourStore = useTourStore();

  return {
    ...state,
    loading,
    isTourRunning,
    activeTourKey,
    progress,
    // Actions
    startTour: tourStore.startTour,
    completeTour: tourStore.completeTour,
    skipTour: tourStore.skipTour,
    stopTour: tourStore.stopTour,
    nextStep: tourStore.nextStep,
    previousStep: tourStore.previousStep,
    goToStep: tourStore.goToStep,
    // State checks
    isEligible: tourStore.isEligible,
    isCompleted: tourStore.isCompleted,
    isSkipped: tourStore.isSkipped,
  };
};
