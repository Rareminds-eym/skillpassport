import React, { useMemo } from 'react';
import { ConnectRoomModal } from './ConnectRoomModal';
import type { ConnectJoinResponse } from '../api/connectClient';

interface SharedRoomPayload {
  title?: string;
  joinData?: ConnectJoinResponse;
}

export const SharedConnectRoomPage: React.FC = () => {
  const payload = useMemo<SharedRoomPayload | null>(() => {
    try {
      const hash = window.location.hash || '';
      const raw = hash.startsWith('#data=') ? hash.slice(6) : '';
      if (!raw) return null;
      const decoded = decodeURIComponent(escape(atob(raw)));
      return JSON.parse(decoded) as SharedRoomPayload;
    } catch {
      return null;
    }
  }, []);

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
