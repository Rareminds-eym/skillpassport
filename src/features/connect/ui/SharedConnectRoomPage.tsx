import React, { useEffect, useMemo } from 'react';
import { ConnectRoomModal } from './ConnectRoomModal';
import type { ConnectJoinResponse } from '../api/connectClient';

interface SharedRoomPayload {
  title?: string;
  joinData?: ConnectJoinResponse;
}

function isAllowedLiveKitServerUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    const isLocal = parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1';
    if (parsed.protocol !== 'wss:' && !(isLocal && parsed.protocol === 'ws:')) {
      return false;
    }
    const configuredUrl = import.meta.env.VITE_LIVEKIT_URL as string | undefined;
    if (configuredUrl) {
      try {
        if (new URL(configuredUrl).hostname === parsed.hostname) {
          return true;
        }
      } catch {
        // Ignore malformed env URL
      }
    }
    return isLocal || parsed.hostname === 'livekit.cloud' || parsed.hostname.endsWith('.livekit.cloud');
  } catch {
    return false;
  }
}

export const SharedConnectRoomPage: React.FC = () => {
  const payload = useMemo<SharedRoomPayload | null>(() => {
    try {
      const hash = window.location.hash || '';
      const raw = hash.startsWith('#data=') ? hash.slice(6) : '';
      if (!raw) return null;
      const bytes = Uint8Array.from(atob(raw), (c) => c.charCodeAt(0));
      const decoded = new TextDecoder().decode(bytes);
      const parsed = JSON.parse(decoded) as SharedRoomPayload;
      const jd = parsed?.joinData;
      if (
        !jd ||
        typeof jd.sessionId !== 'string' ||
        typeof jd.roomName !== 'string' ||
        typeof jd.participantToken !== 'string' ||
        typeof jd.serverUrl !== 'string' ||
        typeof jd.role !== 'string' ||
        !isAllowedLiveKitServerUrl(jd.serverUrl)
      ) {
        return null;
      }
      return parsed;
    } catch {
      return null;
    }
  }, []);

  useEffect(() => {
    if (payload && window.location.hash) {
      window.history.replaceState(null, '', window.location.pathname + window.location.search);
    }
  }, [payload]);

  if (!payload?.joinData?.participantToken || !payload?.joinData?.serverUrl) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-950 p-6 text-center text-white">
        <div className="max-w-md space-y-2 rounded-xl border border-slate-800 bg-slate-900 p-6">
          <h1 className="text-base font-semibold">Invalid or Expired Meeting Link</h1>
          <p className="text-xs text-slate-400">
            Please return to your Online Sessions dashboard and click Join Room again.
          </p>
        </div>
      </div>
    );
  }

  const closeRoom = (ended = false) => {
    if (window.parent && window.parent !== window) {
      window.parent.postMessage({ type: 'CONNECT_ROOM_CLOSED', ended }, '*');
    } else {
      window.close();
    }
  };

  return (
    <ConnectRoomModal
      sessionTitle={payload.title || 'Online Session'}
      joinData={payload.joinData}
      onClose={() => closeRoom(false)}
      onSessionEnded={() => closeRoom(true)}
    />
  );
};

export default SharedConnectRoomPage;
