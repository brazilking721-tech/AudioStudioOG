import {
  get,
  onChildAdded,
  onDisconnect,
  onValue,
  push,
  ref,
  remove,
  runTransaction,
  serverTimestamp,
  set,
  update,
  type Database,
  type Unsubscribe,
} from 'firebase/database';
import type { HostSessionSnapshot, ReceiverInfo } from '../types/protocol';
import {
  ensureFirebaseReady,
  mapFirebaseError,
  SignalingError,
} from './firebaseClient';

export const PAIRING_CODE_TTL_MS = 600_000; // 10 minutes
export const MAX_RECEIVERS_PER_ROOM = 8;

export interface SignalPayload {
  kind: 'offer' | 'answer' | 'ice-candidate';
  sdp?: RTCSessionDescriptionInit | null;
  candidate?: RTCIceCandidateInit;
}

interface RoomReceiverRecord {
  deviceName?: string;
  userAgentSummary?: string;
  joinedAt?: number;
  status?: 'waiting' | 'approved' | 'declined' | 'kicked';
  pairingToken?: string;
}

interface StoredIceCandidate {
  candidate: string;
  sdpMid: string | null;
  sdpMLineIndex: number | null;
  usernameFragment: string | null;
}

function generateSixDigitCode(): string {
  const arr = new Uint32Array(1);
  crypto.getRandomValues(arr);
  return String(100_000 + (arr[0] % 900_000));
}

function generatePairingToken(): string {
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  let out = '';
  for (const b of bytes) {
    out += b.toString(16).padStart(2, '0');
  }
  return out;
}

function sanitizeLabel(raw: string, fallback: string, maxLen = 36): string {
  const cleaned = raw.replace(/[\u0000-\u001F\u007F<>]/g, '').trim();
  return cleaned ? cleaned.slice(0, maxLen) : fallback;
}

function isPrivatePreviewOrigin(origin: string): boolean {
  try {
    return new URL(origin).hostname.startsWith('ais-dev-');
  } catch {
    return false;
  }
}

function buildPairingUrl(origin: string, code: string, token: string): string {
  const url = new URL(origin);
  url.searchParams.set('role', 'receiver');
  url.searchParams.set('pair', code);
  url.searchParams.set('t', token);
  return url.toString();
}

function serializeCandidate(cand: RTCIceCandidateInit): StoredIceCandidate {
  return {
    candidate: String(cand.candidate || ''),
    sdpMid: cand.sdpMid ?? null,
    sdpMLineIndex: typeof cand.sdpMLineIndex === 'number' ? cand.sdpMLineIndex : null,
    usernameFragment: cand.usernameFragment ?? null,
  };
}

function buildSnapshot(
  code: string,
  token: string,
  expiresAt: number,
  origin: string,
): HostSessionSnapshot {
  return {
    sessionId: code,
    pairingCode: code,
    pairingToken: token,
    expiresAt,
    ttlMs: Math.max(0, expiresAt - Date.now()),
    baseUrl: origin,
    pairingUrl: buildPairingUrl(origin, code, token),
    isPrivatePreview: isPrivatePreviewOrigin(origin),
  };
}

export async function testFirebaseConnectivity(): Promise<{
  ok: boolean;
  latencyMs: number;
  detail: string;
}> {
  const started = performance.now();
  try {
    const { db } = await ensureFirebaseReady();
    const snap = await get(ref(db, '.info/connected'));
    const ms = Math.round(performance.now() - started);
    if (snap.val() === true) {
      return {
        ok: true,
        latencyMs: ms,
        detail: `Firebase Realtime Database connected in ${ms} ms.`,
      };
    }
    return {
      ok: false,
      latencyMs: ms,
      detail: 'Firebase initialized, waiting for live socket connection…',
    };
  } catch (err) {
    const mapped = mapFirebaseError(err, 'connection-lost');
    return {
      ok: false,
      latencyMs: Math.round(performance.now() - started),
      detail: mapped.message,
    };
  }
}

export function subscribeConnectionState(
  db: Database,
  onChange: (connected: boolean) => void,
): Unsubscribe {
  return onValue(ref(db, '.info/connected'), (snap) => {
    onChange(snap.val() === true);
  });
}

export interface ActiveHostRoom {
  db: Database;
  hostUid: string;
  code: string;
  token: string;
  snapshot: HostSessionSnapshot;
}

export async function createHostRoom(
  hostNameRaw: string,
  clientOrigin: string,
): Promise<ActiveHostRoom> {
  const { db, uid } = await ensureFirebaseReady();
  const hostName = sanitizeLabel(hostNameRaw, 'Laptop Transmitter', 36);
  const expiresAt = Date.now() + PAIRING_CODE_TTL_MS;
  const token = generatePairingToken();

  for (let attempt = 0; attempt < 12; attempt++) {
    const code = generateSixDigitCode();
    const metaRef = ref(db, `rooms/${code}/meta`);

    try {
      const tx = await runTransaction(metaRef, (current) => {
        if (current && typeof current === 'object') {
          const existingExpiry = Number((current as { expiresAt?: unknown }).expiresAt || 0);
          const existingHost = String((current as { hostUid?: unknown }).hostUid || '');
          if (existingExpiry > Date.now() && existingHost !== uid) {
            return; // Abort transaction, try another unique 6-digit code
          }
        }
        return {
          hostUid: uid,
          hostName,
          pairingToken: token,
          createdAt: serverTimestamp(),
          expiresAt,
          streaming: false,
          sourceLabel: 'None',
        };
      });

      if (tx.committed) {
        try {
          await onDisconnect(ref(db, `rooms/${code}/receivers`)).remove();
          await onDisconnect(ref(db, `rooms/${code}/hostSignals`)).remove();
          await onDisconnect(ref(db, `rooms/${code}/receiverSignals`)).remove();
          await onDisconnect(metaRef).remove();
        } catch {
          // Non-fatal in restricted frames
        }
        return {
          db,
          hostUid: uid,
          code,
          token,
          snapshot: buildSnapshot(code, token, expiresAt, clientOrigin),
        };
      }
    } catch (err) {
      throw mapFirebaseError(err, 'code-generation-failed');
    }
  }

  throw new SignalingError(
    'code-generation-failed',
    'Could not reserve a unique 6-digit code after several attempts. Tap Retry.',
  );
}

export async function closeHostRoom(db: Database, code: string): Promise<void> {
  if (!code) return;
  await Promise.allSettled([
    remove(ref(db, `rooms/${code}/receivers`)),
    remove(ref(db, `rooms/${code}/hostSignals`)),
    remove(ref(db, `rooms/${code}/receiverSignals`)),
  ]);
  await remove(ref(db, `rooms/${code}/meta`)).catch(() => {});
}

export async function updateHostStreamStatus(
  db: Database,
  code: string,
  streaming: boolean,
  sourceLabel: string,
): Promise<void> {
  const safeLabel = sanitizeLabel(sourceLabel, streaming ? 'Live Audio' : 'None', 40);
  await update(ref(db, `rooms/${code}/meta`), {
    streaming: Boolean(streaming),
    sourceLabel: safeLabel,
  });
}

export async function setReceiverStatus(
  db: Database,
  code: string,
  receiverId: string,
  status: 'approved' | 'declined' | 'kicked',
): Promise<void> {
  if (status === 'declined' || status === 'kicked') {
    await update(ref(db, `rooms/${code}/receivers/${receiverId}`), { status });
    window.setTimeout(() => {
      void remove(ref(db, `rooms/${code}/receivers/${receiverId}`)).catch(() => {});
      void remove(ref(db, `rooms/${code}/hostSignals/${receiverId}`)).catch(() => {});
      void remove(ref(db, `rooms/${code}/receiverSignals/${receiverId}`)).catch(() => {});
    }, 1500);
    return;
  }
  await update(ref(db, `rooms/${code}/receivers/${receiverId}`), { status });
}

export async function sendHostSignalToReceiver(
  db: Database,
  code: string,
  receiverId: string,
  payload: SignalPayload,
): Promise<void> {
  const basePath = `rooms/${code}/hostSignals/${receiverId}`;
  if (payload.kind === 'offer' && payload.sdp?.sdp) {
    await remove(ref(db, `${basePath}/ice`)).catch(() => {});
    await set(ref(db, `${basePath}/offer`), {
      type: 'offer',
      sdp: payload.sdp.sdp,
      ts: Date.now(),
    });
  } else if (payload.kind === 'ice-candidate' && payload.candidate?.candidate) {
    await push(ref(db, `${basePath}/ice`), serializeCandidate(payload.candidate));
  }
}

export function subscribeHostRoom(
  db: Database,
  code: string,
  handlers: {
    onReceiversSnapshot: (receivers: ReceiverInfo[]) => void;
    onError: (err: SignalingError) => void;
  },
): Unsubscribe {
  return onValue(
    ref(db, `rooms/${code}/receivers`),
    (snap) => {
      const list: ReceiverInfo[] = [];
      const val = snap.val() as Record<string, RoomReceiverRecord> | null;
      if (val && typeof val === 'object') {
        for (const [receiverId, rec] of Object.entries(val)) {
          if (!rec || typeof rec !== 'object') continue;
          if (rec.status === 'declined' || rec.status === 'kicked') continue;
          list.push({
            receiverId,
            deviceName: sanitizeLabel(String(rec.deviceName || ''), 'Mobile Receiver', 36),
            userAgentSummary: sanitizeLabel(String(rec.userAgentSummary || ''), 'Browser', 36),
            joinedAt: typeof rec.joinedAt === 'number' ? rec.joinedAt : Date.now(),
            approved: rec.status === 'approved',
          });
        }
      }
      handlers.onReceiversSnapshot(list);
    },
    (err) => {
      handlers.onError(mapFirebaseError(err, 'connection-lost'));
    },
  );
}

export function subscribeReceiverSignalsForHost(
  db: Database,
  code: string,
  receiverId: string,
  handlers: {
    onAnswer: (sdp: RTCSessionDescriptionInit) => void;
    onIceCandidate: (candidate: RTCIceCandidateInit) => void;
  },
): () => void {
  const seenIce = new Set<string>();
  let lastAnswerTs = 0;

  const unsubAnswer = onValue(
    ref(db, `rooms/${code}/receiverSignals/${receiverId}/answer`),
    (snap) => {
      const val = snap.val() as { type?: string; sdp?: string; ts?: number } | null;
      if (val && val.type === 'answer' && typeof val.sdp === 'string') {
        const ts = typeof val.ts === 'number' ? val.ts : 1;
        if (ts !== lastAnswerTs) {
          lastAnswerTs = ts;
          handlers.onAnswer({ type: 'answer', sdp: val.sdp });
        }
      }
    },
  );

  const unsubIce = onChildAdded(
    ref(db, `rooms/${code}/receiverSignals/${receiverId}/ice`),
    (snap) => {
      const key = snap.key;
      if (!key || seenIce.has(key)) return;
      seenIce.add(key);
      const val = snap.val() as StoredIceCandidate | null;
      if (val && typeof val.candidate === 'string') {
        handlers.onIceCandidate({
          candidate: val.candidate,
          sdpMid: val.sdpMid ?? undefined,
          sdpMLineIndex: typeof val.sdpMLineIndex === 'number' ? val.sdpMLineIndex : undefined,
          usernameFragment: val.usernameFragment ?? undefined,
        });
      }
    },
  );

  return () => {
    unsubAnswer();
    unsubIce();
  };
}

export interface JoinedReceiverRoom {
  db: Database;
  receiverUid: string;
  code: string;
  hostName: string;
  streaming: boolean;
}

export async function joinHostRoom(params: {
  pairingCode: string;
  pairingToken?: string;
  deviceName: string;
  userAgentSummary: string;
}): Promise<JoinedReceiverRoom> {
  const cleanCode = params.pairingCode.replace(/\D/g, '').slice(0, 6);
  if (cleanCode.length !== 6) {
    throw new SignalingError('wrong-code', 'Wrong code — please enter all 6 digits from your laptop.');
  }

  const { db, uid } = await ensureFirebaseReady();
  const metaRef = ref(db, `rooms/${cleanCode}/meta`);

  let metaSnap;
  try {
    metaSnap = await get(metaRef);
  } catch (err) {
    throw mapFirebaseError(err, 'connection-lost');
  }

  if (!metaSnap.exists()) {
    throw new SignalingError(
      'wrong-code',
      'Wrong code or laptop is offline. Check the 6-digit code shown on your laptop.',
    );
  }

  const meta = metaSnap.val() as {
    hostUid?: string;
    hostName?: string;
    pairingToken?: string;
    expiresAt?: number;
    streaming?: boolean;
  };

  if (typeof meta.expiresAt === 'number' && meta.expiresAt <= Date.now()) {
    throw new SignalingError(
      'code-expired',
      'This 6-digit code has expired. Tap "New" on your laptop and enter the latest code.',
    );
  }

  if (
    params.pairingToken &&
    params.pairingToken.trim() &&
    meta.pairingToken &&
    params.pairingToken.trim() !== meta.pairingToken
  ) {
    throw new SignalingError(
      'wrong-code',
      'QR link expired. Type the latest 6-digit code shown on your laptop.',
    );
  }

  const receiverRef = ref(db, `rooms/${cleanCode}/receivers/${uid}`);
  try {
    await set(receiverRef, {
      deviceName: sanitizeLabel(params.deviceName, 'Mobile Receiver', 36),
      userAgentSummary: sanitizeLabel(params.userAgentSummary, 'Browser', 36),
      joinedAt: Date.now(),
      status: 'waiting',
      ...(params.pairingToken?.trim()
        ? { pairingToken: params.pairingToken.trim().slice(0, 64) }
        : {}),
    });
    await remove(ref(db, `rooms/${cleanCode}/receiverSignals/${uid}`)).catch(() => {});
    try {
      await onDisconnect(receiverRef).remove();
    } catch {
      // Non-fatal
    }
  } catch (err) {
    throw mapFirebaseError(err, 'permission-denied');
  }

  return {
    db,
    receiverUid: uid,
    code: cleanCode,
    hostName: sanitizeLabel(String(meta.hostName || ''), 'Laptop', 36),
    streaming: Boolean(meta.streaming),
  };
}

export async function leaveHostRoom(db: Database, code: string, receiverUid: string): Promise<void> {
  if (!code || !receiverUid) return;
  await Promise.allSettled([
    remove(ref(db, `rooms/${code}/receivers/${receiverUid}`)),
    remove(ref(db, `rooms/${code}/receiverSignals/${receiverUid}`)),
  ]);
}

export async function sendReceiverSignalToHost(
  db: Database,
  code: string,
  receiverUid: string,
  payload: SignalPayload,
): Promise<void> {
  const basePath = `rooms/${code}/receiverSignals/${receiverUid}`;
  if (payload.kind === 'answer' && payload.sdp?.sdp) {
    await remove(ref(db, `${basePath}/ice`)).catch(() => {});
    await set(ref(db, `${basePath}/answer`), {
      type: 'answer',
      sdp: payload.sdp.sdp,
      ts: Date.now(),
    });
  } else if (payload.kind === 'ice-candidate' && payload.candidate?.candidate) {
    await push(ref(db, `${basePath}/ice`), serializeCandidate(payload.candidate));
  }
}

export function subscribeReceiverRoom(
  db: Database,
  code: string,
  receiverUid: string,
  handlers: {
    onRoomMeta: (meta: { exists: boolean; hostName: string; streaming: boolean }) => void;
    onStatusChange: (status: 'waiting' | 'approved' | 'declined' | 'kicked' | 'removed') => void;
    onOffer: (sdp: RTCSessionDescriptionInit) => void;
    onIceCandidate: (candidate: RTCIceCandidateInit) => void;
    onError: (err: SignalingError) => void;
  },
): () => void {
  let lastOfferTs = 0;
  const seenIce = new Set<string>();

  const unsubMeta = onValue(
    ref(db, `rooms/${code}/meta`),
    (snap) => {
      if (!snap.exists()) {
        handlers.onRoomMeta({ exists: false, hostName: '', streaming: false });
        return;
      }
      const val = snap.val() as { hostName?: string; streaming?: boolean };
      handlers.onRoomMeta({
        exists: true,
        hostName: sanitizeLabel(String(val.hostName || ''), 'Laptop', 36),
        streaming: Boolean(val.streaming),
      });
    },
    (err) => handlers.onError(mapFirebaseError(err, 'connection-lost')),
  );

  const unsubStatus = onValue(
    ref(db, `rooms/${code}/receivers/${receiverUid}/status`),
    (snap) => {
      if (!snap.exists()) {
        handlers.onStatusChange('removed');
        return;
      }
      const status = String(snap.val() || 'waiting');
      if (status === 'approved' || status === 'declined' || status === 'kicked' || status === 'waiting') {
        handlers.onStatusChange(status);
      }
    },
    (err) => handlers.onError(mapFirebaseError(err, 'connection-lost')),
  );

  const unsubOffer = onValue(
    ref(db, `rooms/${code}/hostSignals/${receiverUid}/offer`),
    (snap) => {
      const val = snap.val() as { type?: string; sdp?: string; ts?: number } | null;
      if (val && val.type === 'offer' && typeof val.sdp === 'string') {
        const ts = typeof val.ts === 'number' ? val.ts : 1;
        if (ts !== lastOfferTs) {
          lastOfferTs = ts;
          handlers.onOffer({ type: 'offer', sdp: val.sdp });
        }
      }
    },
    (err) => handlers.onError(mapFirebaseError(err, 'connection-lost')),
  );

  const unsubIce = onChildAdded(
    ref(db, `rooms/${code}/hostSignals/${receiverUid}/ice`),
    (snap) => {
      const key = snap.key;
      if (!key || seenIce.has(key)) return;
      seenIce.add(key);
      const val = snap.val() as StoredIceCandidate | null;
      if (val && typeof val.candidate === 'string') {
        handlers.onIceCandidate({
          candidate: val.candidate,
          sdpMid: val.sdpMid ?? undefined,
          sdpMLineIndex: typeof val.sdpMLineIndex === 'number' ? val.sdpMLineIndex : undefined,
          usernameFragment: val.usernameFragment ?? undefined,
        });
      }
    },
  );

  return () => {
    unsubMeta();
    unsubStatus();
    unsubOffer();
    unsubIce();
  };
}
