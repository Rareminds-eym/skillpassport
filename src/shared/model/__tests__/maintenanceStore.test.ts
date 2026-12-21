import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../api/ssoClient', () => ({
  ssoClient: { getAccessToken: () => null, onAuthStateChange: () => () => {} },
}));
vi.mock('../../api/wsRealtimeClient', () => ({
  getWSClient: () => ({ subscribeToBroadcast: () => () => {}, connect: () => {} }),
}));

const STORAGE_KEY = 'sp_maintenance_bypass';
const fetchMock = vi.fn();

function stateResponse(body: Record<string, unknown>) {
  return new Response(JSON.stringify(body), { status: 200 });
}

function sentBypassHeader(callIndex: number): string | undefined {
  const init = fetchMock.mock.calls[callIndex][1] as RequestInit | undefined;
  return (init?.headers as Record<string, string> | undefined)?.['X-Maintenance-Bypass'];
}

async function loadStore() {
  vi.resetModules();
  return import('../maintenanceStore');
}

function setVisibility(state: 'visible' | 'hidden') {
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: state });
  document.dispatchEvent(new Event('visibilitychange'));
}

beforeEach(() => {
  localStorage.clear();
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(async () => {
  (await import('../maintenanceStore')).cleanupMaintenanceStore();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('maintenance store bypass access', () => {
  it('grants access only after the server confirms a submitted code', async () => {
    const { useMaintenanceStore } = await loadStore();
    fetchMock.mockResolvedValueOnce(stateResponse({ maintenance_mode: 'true', bypass_valid: true }));

    await expect(useMaintenanceStore.getState().submitBypassToken('code-1')).resolves.toBe(true);

    expect(sentBypassHeader(0)).toBe('code-1');
    expect(useMaintenanceStore.getState().hasBypassAccess).toBe(true);
    expect(localStorage.getItem(STORAGE_KEY)).toBe('code-1');
  });

  it('keeps access closed and stores nothing for a rejected code', async () => {
    const { useMaintenanceStore } = await loadStore();
    fetchMock.mockResolvedValueOnce(stateResponse({ maintenance_mode: 'true', bypass_valid: false }));

    await expect(useMaintenanceStore.getState().submitBypassToken('wrong')).resolves.toBe(false);

    expect(useMaintenanceStore.getState().hasBypassAccess).toBe(false);
    expect(localStorage.getItem(STORAGE_KEY)).toBeNull();
  });

  it('discards a stored code once the server stops accepting it', async () => {
    localStorage.setItem(STORAGE_KEY, 'old-code');
    const { useMaintenanceStore } = await loadStore();
    fetchMock.mockResolvedValueOnce(stateResponse({ maintenance_mode: 'true', bypass_valid: true }));
    await useMaintenanceStore.getState().checkMaintenanceMode();
    expect(sentBypassHeader(0)).toBe('old-code');
    expect(useMaintenanceStore.getState().hasBypassAccess).toBe(true);

    fetchMock.mockResolvedValueOnce(stateResponse({ maintenance_mode: 'true', bypass_valid: false }));
    await useMaintenanceStore.getState().refetchMaintenanceState();

    expect(useMaintenanceStore.getState().hasBypassAccess).toBe(false);
    expect(useMaintenanceStore.getState().localBypassToken).toBeNull();
    expect(localStorage.getItem(STORAGE_KEY)).toBeNull();
  });

  it('sends no bypass header when no code is stored', async () => {
    const { useMaintenanceStore } = await loadStore();
    fetchMock.mockResolvedValueOnce(stateResponse({ maintenance_mode: 'false' }));
    await useMaintenanceStore.getState().checkMaintenanceMode();

    expect(sentBypassHeader(0)).toBeUndefined();
    expect(useMaintenanceStore.getState().isMaintenanceMode).toBe(false);
  });
});

describe('maintenance store polling', () => {
  it('polls only while the tab is visible and refreshes on return', async () => {
    vi.useFakeTimers();
    setVisibility('visible');
    const { useMaintenanceStore } = await loadStore();
    fetchMock.mockImplementation(async () => stateResponse({ maintenance_mode: 'false' }));
    await useMaintenanceStore.getState().checkMaintenanceMode();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(30_000);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    setVisibility('hidden');
    await vi.advanceTimersByTimeAsync(120_000);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    setVisibility('visible');
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });
});
