import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { LiveKitRoom, VideoConference, RoomAudioRenderer, useRoomContext } from '@livekit/components-react';
import { RoomEvent, type Room } from 'livekit-client';
import '@livekit/components-styles';
import { Hand, Mic, Video, MonitorUp, X, PhoneOff } from 'lucide-react';
import {
  connectApi,
  setConnectRoomToken,
  type ConnectAttendanceItem,
  type ConnectJoinResponse,
  type ConnectTrackSource,
} from '../api/connectClient';
import { RealtimeService } from '@/shared/api/realtimeService';

interface ConnectRoomModalProps {
  sessionTitle: string;
  joinData: ConnectJoinResponse;
  onClose: () => void;
  onSessionEnded?: () => void;
}

interface RaisedHandEntry {
  id: string;
  name: string;
}

const RoomRaiseHandListener: React.FC<{
  roomRef: React.MutableRefObject<Room | null>;
  onHandEvent: (uid: string, name: string, raised: boolean) => void;
}> = ({ roomRef, onHandEvent }) => {
  const room = useRoomContext();
  useEffect(() => {
    roomRef.current = room;
    const onData = (payload: Uint8Array) => {
      try {
        const msg = JSON.parse(new TextDecoder().decode(payload));
        if (msg?.eventType === 'raise_hand' && msg.userId) {
          onHandEvent(String(msg.userId), String(msg.userName || msg.userId), Boolean(msg.raised));
        }
      } catch {
        // Ignore non-JSON messages
      }
    };
    room.on(RoomEvent.DataReceived, onData);
    return () => {
      room.off(RoomEvent.DataReceived, onData);
      roomRef.current = null;
    };
  }, [room, roomRef, onHandEvent]);
  return null;
};

export const ConnectRoomModal: React.FC<ConnectRoomModalProps> = ({
  sessionTitle,
  joinData,
  onClose,
  onSessionEnded,
}) => {
  const isHost =
    joinData.role === 'host' ||
    joinData.role === 'teacher' ||
    joinData.role === 'co_host';

  const [raisedHands, setRaisedHands] = useState<RaisedHandEntry[]>([]);
  const [handRaised, setHandRaised] = useState(false);
  const [participants, setParticipants] = useState<ConnectAttendanceItem[]>([]);
  const [showHostControls, setShowHostControls] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const roomRef = useRef<Room | null>(null);
  const closingRef = useRef(false);
  const onCloseRef = useRef(onClose);
  const onSessionEndedRef = useRef(onSessionEnded);
  onCloseRef.current = onClose;
  onSessionEndedRef.current = onSessionEnded;

  const updateRaisedHand = useCallback((rawUid: string, name: string, raised: boolean) => {
    const uid = rawUid.includes(':') ? rawUid.split(':').pop() || rawUid : rawUid;
    setRaisedHands((prev) =>
      raised
        ? [...prev.filter((h) => h.id !== uid), { id: uid, name }]
        : prev.filter((h) => h.id !== uid),
    );
  }, []);

  useEffect(() => {
    setConnectRoomToken(joinData.roomToken || null);
    return () => setConnectRoomToken(null);
  }, [joinData.roomToken]);

  useEffect(() => {
    const channelName = `connect:session:${joinData.sessionId}`;
    let active = true;
    let sub: { unsubscribe: () => void } | null = null;
    void RealtimeService.createBroadcastChannel(channelName, (msg) => {
      if (msg.payload?.eventType === 'stage_grant_updated') {
        setStatusMsg('Host updated participant media permissions.');
      } else if (msg.payload?.eventType === 'session_ended') {
        onSessionEndedRef.current?.();
        onCloseRef.current();
      }
    })
      .then((handle) => {
        if (!active) handle.unsubscribe();
        else sub = handle;
      })
      .catch(() => undefined);
    return () => {
      active = false;
      sub?.unsubscribe();
    };
  }, [joinData.sessionId]);

  const loadParticipants = async () => {
    try {
      const res = await connectApi.getAttendance(joinData.sessionId);
      setParticipants(res.attendance || []);
    } catch {
      // Non-fatal
    }
  };

  useEffect(() => {
    if (isHost && showHostControls) {
      void loadParticipants();
    }
  }, [isHost, showHostControls]);

  const toggleRaiseHand = async () => {
    const next = !handRaised;
    setHandRaised(next);
    const lp = roomRef.current?.localParticipant;
    const uid = lp?.identity || 'self';
    const name = lp?.name || uid;
    updateRaisedHand(uid, name, next);
    if (lp) {
      const data = new TextEncoder().encode(
        JSON.stringify({ eventType: 'raise_hand', userId: uid, userName: name, raised: next }),
      );
      await lp.publishData(data, { reliable: true }).catch(() => undefined);
    }
  };

  const handleStageGrant = async (
    targetUserId: string,
    trackSource: ConnectTrackSource,
    action: 'grant' | 'revoke',
  ) => {
    try {
      await connectApi.updateStageGrant(joinData.sessionId, {
        targetUserId,
        trackSource,
        action,
      });
      setStatusMsg(`${action === 'grant' ? 'Allowed' : 'Revoked'} ${trackSource} for user.`);
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : 'Failed to update permission');
    }
  };

  const handleLeaveRoom = () => {
    if (closingRef.current) return;
    closingRef.current = true;
    void connectApi.leaveSession(joinData.sessionId).catch(() => undefined);
    onClose();
  };

  const handleEndSession = async () => {
    if (closingRef.current) return;
    try {
      await connectApi.endSession(joinData.sessionId);
      closingRef.current = true;
      onSessionEnded?.();
      onClose();
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : 'Failed to end session');
    }
  };

  return createPortal(
    <div className="fixed inset-0 z-[2147483647] flex flex-col bg-slate-950 text-white">
      <style>{'[id^="zsiq"], .zsiq_floatmain { display: none !important; }'}</style>
      {/* Top Bar */}
      <div className="flex items-center justify-between border-b border-slate-800 px-4 py-2.5">
        <div className="flex items-center gap-3">
          <span className="inline-block h-2.5 w-2.5 rounded-full bg-emerald-400" />
          <h2 className="text-sm font-semibold sm:text-base">{sessionTitle}</h2>
          <span className="rounded bg-slate-800 px-2 py-0.5 text-xs uppercase text-slate-300">
            {joinData.role}
          </span>
          {raisedHands.length > 0 && (
            <span className="flex items-center gap-1 rounded-full bg-amber-500/20 px-2.5 py-0.5 text-xs font-medium text-amber-300">
              <Hand className="h-3.5 w-3.5" />
              {raisedHands.map((h) => h.name).join(', ')}
            </span>
          )}
          {statusMsg && <span className="text-xs text-amber-300">{statusMsg}</span>}
        </div>

        <div className="flex items-center gap-2">
          {!isHost && (
            <button
              type="button"
              onClick={toggleRaiseHand}
              className={`flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition ${handRaised ? 'bg-amber-500 text-slate-950' : 'bg-slate-800 text-slate-200 hover:bg-slate-700'
                }`}
            >
              <Hand className="h-4 w-4" />
              {handRaised ? 'Lower Hand' : 'Raise Hand'}
            </button>
          )}

          {isHost && (
            <>
              <button
                type="button"
                onClick={() => setShowHostControls((v) => !v)}
                className="rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-medium hover:bg-indigo-500"
              >
                Host Controls {raisedHands.length > 0 ? `(${raisedHands.length} raised)` : ''}
              </button>
              <button
                type="button"
                onClick={handleEndSession}
                className="flex items-center gap-1 rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-medium hover:bg-rose-500"
              >
                <PhoneOff className="h-3.5 w-3.5" />
                End Session
              </button>
            </>
          )}

          <button
            type="button"
            onClick={handleLeaveRoom}
            className="rounded-lg bg-slate-800 p-1.5 text-slate-300 hover:bg-slate-700"
            title="Leave view"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Main Content */}
      <div className="relative flex flex-1 overflow-hidden">
        <div className="flex-1">
          <LiveKitRoom
            token={joinData.participantToken}
            serverUrl={joinData.serverUrl}
            audio={joinData.canPublish}
            video={false}
            data-lk-theme="default"
            style={{ height: '100%', width: '100%' }}
            onDisconnected={handleLeaveRoom}
          >
            <VideoConference />
            <RoomAudioRenderer />
            <RoomRaiseHandListener roomRef={roomRef} onHandEvent={updateRaisedHand} />
          </LiveKitRoom>
        </div>

        {/* Host Controls Drawer */}
        {isHost && showHostControls && (
          <div className="w-80 overflow-y-auto border-l border-slate-800 bg-slate-900 p-4">
            <div className="mb-3 flex items-center justify-between">
              <h3 className="text-sm font-semibold">Participant Media Controls</h3>
              <button
                type="button"
                onClick={loadParticipants}
                className="text-xs text-indigo-400 hover:underline"
              >
                Refresh
              </button>
            </div>

            {raisedHands.length > 0 && (
              <div className="mb-4 rounded-lg border border-amber-500/30 bg-amber-500/10 p-2.5">
                <p className="mb-1 text-xs font-semibold text-amber-300">Raised Hands</p>
                {raisedHands.map((h) => (
                  <div key={h.id} className="mt-1 flex items-center justify-between text-xs">
                    <span className="truncate">{h.name}</span>
                    <div className="flex flex-wrap gap-1">
                      <button
                        type="button"
                        onClick={() => handleStageGrant(h.id, 'microphone', 'grant')}
                        className="rounded bg-emerald-600 px-2 py-0.5 text-[11px]"
                      >
                        Allow Mic
                      </button>
                      <button
                        type="button"
                        onClick={() => handleStageGrant(h.id, 'camera', 'grant')}
                        className="rounded bg-indigo-600 px-2 py-0.5 text-[11px]"
                      >
                        Allow Cam
                      </button>
                      <button
                        type="button"
                        onClick={() => handleStageGrant(h.id, 'screen_share', 'grant')}
                        className="rounded bg-blue-600 px-2 py-0.5 text-[11px]"
                      >
                        Allow Screen
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}

            <div className="space-y-2">
              {participants
                .filter(
                  (p) =>
                    (p.role === 'learner' || p.role === 'attendee') &&
                    (p.grant_state === 'admitted' || Boolean(p.connect_attendance_summary?.first_join)),
                )
                .map((p) => (
                  <div key={p.id} className="rounded-lg border border-slate-800 bg-slate-950 p-2.5 text-xs">
                    <div className="mb-2 flex items-center justify-between">
                      <span className="truncate font-medium text-slate-200">{p.user_name || p.user_id}</span>
                      <span className="text-[10px] uppercase text-slate-400">{p.role}</span>
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      <button
                        type="button"
                        onClick={() => handleStageGrant(p.user_id, 'microphone', 'grant')}
                        className="flex items-center gap-1 rounded bg-emerald-700 px-2 py-1 hover:bg-emerald-600"
                      >
                        <Mic className="h-3 w-3" /> +Mic
                      </button>
                      <button
                        type="button"
                        onClick={() => handleStageGrant(p.user_id, 'microphone', 'revoke')}
                        className="rounded bg-slate-800 px-2 py-1 text-slate-300 hover:bg-slate-700"
                      >
                        -Mic
                      </button>
                      <button
                        type="button"
                        onClick={() => handleStageGrant(p.user_id, 'camera', 'grant')}
                        className="flex items-center gap-1 rounded bg-indigo-700 px-2 py-1 hover:bg-indigo-600"
                      >
                        <Video className="h-3 w-3" /> +Cam
                      </button>
                      <button
                        type="button"
                        onClick={() => handleStageGrant(p.user_id, 'camera', 'revoke')}
                        className="rounded bg-slate-800 px-2 py-1 text-slate-300 hover:bg-slate-700"
                      >
                        -Cam
                      </button>
                      <button
                        type="button"
                        onClick={() => handleStageGrant(p.user_id, 'screen_share', 'grant')}
                        className="flex items-center gap-1 rounded bg-blue-700 px-2 py-1 hover:bg-blue-600"
                      >
                        <MonitorUp className="h-3 w-3" /> +Screen
                      </button>
                      <button
                        type="button"
                        onClick={() => handleStageGrant(p.user_id, 'screen_share', 'revoke')}
                        className="rounded bg-slate-800 px-2 py-1 text-slate-300 hover:bg-slate-700"
                      >
                        -Screen
                      </button>
                    </div>
                  </div>
                ))}
            </div>
          </div>
        )}
      </div>
    </div>,
    document.body
  );
};
