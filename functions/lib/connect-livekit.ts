import type { PagesEnv, RealtimeWorkerRpc } from './types';

export type ConnectTrackSource = 'camera' | 'microphone' | 'screen_share';

export function isLiveKitConfigured(env: PagesEnv): boolean {
  return Boolean(env.REALTIME_WORKER || (env.LIVEKIT_URL && env.LIVEKIT_API_KEY && env.LIVEKIT_API_SECRET));
}

function getRealtimeWorker(env: PagesEnv): RealtimeWorkerRpc {
  if (!env.REALTIME_WORKER) {
    throw new Error('REALTIME_WORKER_NOT_BOUND');
  }
  return env.REALTIME_WORKER;
}

export async function createLiveKitRoom(
  env: PagesEnv,
  input: {
    roomName: string;
    maxParticipants?: number;
    emptyTimeoutSeconds?: number;
  },
) {
  return getRealtimeWorker(env).createLiveKitRoom(input);
}

export async function closeLiveKitRoom(env: PagesEnv, roomName: string): Promise<void> {
  await getRealtimeWorker(env).closeLiveKitRoom(roomName);
}

export async function mintLiveKitToken(
  env: PagesEnv,
  input: {
    roomName: string;
    identity: string;
    name?: string;
    isHost?: boolean;
    canPublish?: boolean;
    canPublishSources?: ConnectTrackSource[];
    ttlSeconds?: number;
  },
): Promise<{ serverUrl: string; participantToken: string; expiresAt: string }> {
  return getRealtimeWorker(env).mintLiveKitToken(input);
}

export async function updateLiveKitParticipantPermissions(
  env: PagesEnv,
  input: {
    roomName: string;
    identity: string;
    canPublish: boolean;
    canPublishSources?: ConnectTrackSource[];
  },
) {
  return getRealtimeWorker(env).updateLiveKitParticipantPermissions(input);
}

export async function verifyLiveKitWebhook(
  env: PagesEnv,
  rawBody: string,
  authHeader: string | null,
) {
  return getRealtimeWorker(env).verifyLiveKitWebhook(rawBody, authHeader);
}
