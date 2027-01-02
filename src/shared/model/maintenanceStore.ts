import { create } from 'zustand';
import { getWSClient } from '../api/wsRealtimeClient';
import { ssoClient } from '../api/ssoClient';

const BYPASS_STORAGE_KEY = 'sp_maintenance_bypass';
/** Carries the visitor's bypass code; the server compares it and never returns the stored token. */
const BYPASS_HEADER = 'X-Maintenance-Bypass';

interface MaintenanceState {
  isMaintenanceMode: boolean;
  /** Set only from the server's verdict on the locally stored bypass code. */
  hasBypassAccess: boolean;
  localBypassToken: string | null;
  maintenanceLoading: boolean;
  checkMaintenanceMode: () => Promise<void>;
  refetchMaintenanceState: () => Promise<void>;
  setLocalBypassToken: (token: string | null) => void;
  submitBypassToken: (token: string) => Promise<boolean>;
}

interface MaintenanceStateResponse {
  maintenance_mode: string;
  bypass_valid?: boolean;
}

type SetMaintenanceState = (partial: Partial<MaintenanceState>) => void;

let _unsubBroadcast: (() => void) | null = null;
let _unsubAuth: (() => void) | null = null;
let _pollTimer: ReturnType<typeof setInterval> | null = null;
let _visibilityHandler: (() => void) | null = null;
let _hasChecked = false;

const POLL_INTERVAL_MS = 30_000;

async function fetchMaintenanceStateFromApi(bypassToken: string | null) {
  const res = await fetch('/api/maintenance/state', {
    headers: bypassToken ? { [BYPASS_HEADER]: bypassToken } : undefined,
  });
  if (!res.ok) return null;
  return await res.json() as MaintenanceStateResponse;
}

/** Applies a server response; a stored code the server rejects is discarded. */
function applyMaintenanceState(
  set: SetMaintenanceState,
  data: MaintenanceStateResponse,
  presentedToken: string | null,
) {
  const hasBypassAccess = presentedToken !== null && data.bypass_valid === true;
  if (presentedToken !== null && !hasBypassAccess) {
    localStorage.removeItem(BYPASS_STORAGE_KEY);
    set({ localBypassToken: null });
  }
  set({
    isMaintenanceMode: data.maintenance_mode === 'true',
    hasBypassAccess,
    maintenanceLoading: false,
  });
}

function clearPollTimer() {
  if (_pollTimer) {
    clearInterval(_pollTimer);
    _pollTimer = null;
  }
}

function stopPolling() {
  clearPollTimer();
  if (_visibilityHandler) {
    document.removeEventListener('visibilitychange', _visibilityHandler);
    _visibilityHandler = null;
  }
}

/** Polls only while the tab is visible; becoming visible refreshes immediately. */
function startPolling() {
  stopPolling();

  const refresh = () => { void useMaintenanceStore.getState().refetchMaintenanceState(); };
  const startTimer = () => {
    if (!_pollTimer) _pollTimer = setInterval(refresh, POLL_INTERVAL_MS);
  };

  _visibilityHandler = () => {
    if (document.visibilityState === 'visible') {
      refresh();
      startTimer();
    } else {
      clearPollTimer();
    }
  };
  document.addEventListener('visibilitychange', _visibilityHandler);
  if (document.visibilityState === 'visible') startTimer();
}

export const useMaintenanceStore = create<MaintenanceState>((set) => ({
  isMaintenanceMode: false,
  hasBypassAccess: false,
  localBypassToken: localStorage.getItem(BYPASS_STORAGE_KEY),
  maintenanceLoading: true,
  checkMaintenanceMode: async () => {
    if (_hasChecked) return;
    _hasChecked = true;

    set({ maintenanceLoading: true });
    try {
      const presentedToken = useMaintenanceStore.getState().localBypassToken;
      const data = await fetchMaintenanceStateFromApi(presentedToken);
      if (!data) {
        throw new Error('Failed to fetch maintenance state');
      }
      applyMaintenanceState(set, data, presentedToken);

      const broadcastHandler = (event: Record<string, unknown>) => {
        if (event.type !== 'broadcast') return;
        const payload = event.payload as Record<string, unknown> | undefined;
        if (!payload?.key) return;
        if (payload.key === 'maintenance_mode') {
          set({ isMaintenanceMode: payload.value === 'true' });
        } else if (payload.key === 'maintenance_bypass_token') {
          // The broadcast only signals a change; re-verify a stored code with the server.
          if (useMaintenanceStore.getState().localBypassToken !== null) {
            void useMaintenanceStore.getState().refetchMaintenanceState();
          }
        }
      };

      const token = ssoClient.getAccessToken();
      if (token) {
        if (_unsubBroadcast) {
          _unsubBroadcast();
        }
        const ws = getWSClient();
        _unsubBroadcast = ws.subscribeToBroadcast('maintenance-config-updates', broadcastHandler);
      } else {
        startPolling();
      }

      if (_unsubAuth) {
        _unsubAuth();
      }
      _unsubAuth = ssoClient.onAuthStateChange(() => {
        if (ssoClient.getAccessToken()) {
          stopPolling();
          if (!_unsubBroadcast) {
            const ws = getWSClient();
            _unsubBroadcast = ws.subscribeToBroadcast('maintenance-config-updates', broadcastHandler);
          }
          getWSClient().connect();
          if (_unsubAuth) {
            _unsubAuth();
            _unsubAuth = null;
          }
        }
      });
    } catch (error) {
      console.error('Failed to check maintenance mode', error);
      set({ isMaintenanceMode: false, hasBypassAccess: false, maintenanceLoading: false });
    }
  },
  refetchMaintenanceState: async () => {
    const presentedToken = useMaintenanceStore.getState().localBypassToken;
    const data = await fetchMaintenanceStateFromApi(presentedToken);
    if (data) {
      applyMaintenanceState(set, data, presentedToken);
    }
  },
  setLocalBypassToken: (token: string | null) => {
    if (token) {
      localStorage.setItem(BYPASS_STORAGE_KEY, token);
    } else {
      localStorage.removeItem(BYPASS_STORAGE_KEY);
    }
    // Access is granted only by the server's verdict, never by setting a code locally.
    set({ localBypassToken: token, hasBypassAccess: false });
  },
  submitBypassToken: async (token: string) => {
    try {
      const data = await fetchMaintenanceStateFromApi(token);
      if (data?.bypass_valid === true) {
        localStorage.setItem(BYPASS_STORAGE_KEY, token);
        set({ localBypassToken: token });
        applyMaintenanceState(set, data, token);
        return true;
      }
      if (data) {
        set({ isMaintenanceMode: data.maintenance_mode === 'true' });
      }
      return false;
    } catch {
      return false;
    }
  },
}));

export const initializeMaintenanceStore = () => {
  useMaintenanceStore.getState().checkMaintenanceMode();
};

export const cleanupMaintenanceStore = () => {
  if (_unsubBroadcast) {
    _unsubBroadcast();
    _unsubBroadcast = null;
  }
  if (_unsubAuth) {
    _unsubAuth();
    _unsubAuth = null;
  }
  stopPolling();
  _hasChecked = false;
};
