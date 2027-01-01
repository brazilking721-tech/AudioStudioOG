import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import express from 'express';
import QRCode from 'qrcode';
import { WebSocketServer, WebSocket } from 'ws';
import type {
  ClientToServerMessage,
  HostSessionSnapshot,
  IceServerConfig,
  ReceiverInfo,
  ServerToClientMessage,
} from './src/types/protocol.ts';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const PAIRING_CODE_TTL_MS = Math.max(
  60_000,
  Math.min(1_800_000, Number(process.env.PAIRING_CODE_TTL_MS || 600_000)),
);
const MAX_RECEIVERS_PER_SESSION = 8;
const MAX_JOIN_ATTEMPTS_PER_MINUTE = 30;
const MAX_QR_REQUESTS_PER_MINUTE = 120;
const HOST_DISCONNECT_GRACE_MS = 90_000;
const HTTP_HOST_IDLE_MS = 120_000;
const HTTP_RECEIVER_IDLE_MS = 45_000;
const MAX_QUEUE_SIZE = 200;
const WS_MAX_PAYLOAD = 64 * 1024;
const IS_PROD = process.env.NODE_ENV === 'production';

interface ReceiverRecord {
  receiverId: string;
  receiverTokenHash: string;
  deviceName: string;
  userAgentSummary: string;
  joinedAt: number;
  approved: boolean;
  ws: WebSocket | null;
  queue: ServerToClientMessage[];
  lastSeenAt: number;
}

interface HostSession {
  sessionId: string;
  hostTokenHash: string;
  hostName: string;
  pairingCode: string;
  pairingToken: string;
  expiresAt: number;
  hostWs: WebSocket | null;
  hostQueue: ServerToClientMessage[];
  lastHostSeenAt: number;
  disconnectTimer: ReturnType<typeof setTimeout> | null;
  streaming: boolean;
  sourceLabel: string;
  receivers: Map<string, ReceiverRecord>;
  baseUrl: string;
}

interface SocketMeta {
  role: 'host' | 'receiver' | null;
  sessionId: string | null;
  receiverId: string | null;
  ip: string;
}

const sessions = new Map<string, HostSession>();
const codeToSessionId = new Map<string, string>();
const socketMeta = new WeakMap<WebSocket, SocketMeta>();
const joinAttemptsByIp = new Map<string, number[]>();
const qrRequestsByIp = new Map<string, number[]>();

function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

function timingSafeMatch(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function sanitizeLabel(input: unknown, fallback: string, maxLen = 40): string {
  if (typeof input !== 'string') return fallback;
  const cleaned = input.replace(/[\u0000-\u001F\u007F<>]/g, '').trim();
  return cleaned ? cleaned.slice(0, maxLen) : fallback;
}

function generateUniquePairingCode(): string {
  for (let i = 0; i < 64; i++) {
    const code = String(crypto.randomInt(100_000, 1_000_000));
    if (!codeToSessionId.has(code)) {
      return code;
    }
  }
  return String(crypto.randomInt(100_000, 1_000_000));
}

function generatePairingToken(): string {
  return crypto.randomBytes(18).toString('base64url');
}

function isLoopbackHost(originOrHost: string): boolean {
  try {
    const h = originOrHost.includes('://') ? new URL(originOrHost).hostname : originOrHost.split(':')[0];
    return h === 'localhost' || h === '127.0.0.1' || h === '::1' || h === '[::1]';
  } catch {
    return false;
  }
}

function isPrivateLanIpv4(addr: string): boolean {
  if (addr.startsWith('192.168.') || addr.startsWith('10.')) return true;
  if (addr.startsWith('172.')) {
    const second = Number(addr.split('.')[1]);
    return second >= 16 && second <= 31;
  }
  return false;
}

function getLanUrls(): string[] {
  const urls: string[] = [];
  const nets = os.networkInterfaces();
  for (const entries of Object.values(nets)) {
    if (!entries) continue;
    for (const info of entries) {
      if (info.family === 'IPv4' && !info.internal && isPrivateLanIpv4(info.address)) {
        urls.push(`http://${info.address}:${PORT}`);
      }
    }
  }
  return Array.from(new Set(urls));
}

function sanitizeClientOrigin(raw: unknown): string | null {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

function resolveRequestBaseUrl(req: http.IncomingMessage, clientOrigin?: unknown): string {
  // 1. Prefer the exact origin open in the host browser (so shared/published URLs work cleanly)
  const validClientOrigin = sanitizeClientOrigin(clientOrigin);
  if (validClientOrigin && !isLoopbackHost(validClientOrigin)) {
    return validClientOrigin;
  }

  // 2. Otherwise inspect forwarded / request host headers
  const forwardedProto = req.headers['x-forwarded-proto'];
  const proto =
    typeof forwardedProto === 'string'
      ? forwardedProto.split(',')[0].trim()
      : 'http';
  const hostHeader = req.headers['x-forwarded-host'] || req.headers.host || `localhost:${PORT}`;
  const host = typeof hostHeader === 'string' ? hostHeader.split(',')[0].trim() : `localhost:${PORT}`;
  const safeProto = proto === 'https' || proto === 'http' ? proto : 'http';
  const headerOrigin = `${safeProto}://${host}`;
  if (!isLoopbackHost(headerOrigin)) {
    return headerOrigin;
  }

  // 3. When running locally on localhost, use the laptop's real Wi-Fi LAN IP so phones can scan the QR
  const lanUrls = getLanUrls();
  if (lanUrls.length > 0) {
    return lanUrls[0];
  }

  // 4. Last fallback: APP_URL if configured
  const envUrl = process.env.APP_URL?.trim();
  if (envUrl && envUrl !== 'MY_APP_URL') {
    const validEnv = sanitizeClientOrigin(envUrl);
    if (validEnv) return validEnv;
  }

  return validClientOrigin || headerOrigin;
}

function isPrivateDevPreviewUrl(urlStr: string): boolean {
  try {
    const hostname = new URL(urlStr).hostname;
    return hostname.startsWith('ais-dev-');
  } catch {
    return false;
  }
}

function buildPairingUrl(baseUrl: string, code: string, token: string): string {
  const url = new URL(baseUrl);
  url.searchParams.set('role', 'receiver');
  url.searchParams.set('pair', code);
  url.searchParams.set('t', token);
  return url.toString();
}

function toSnapshot(session: HostSession): HostSessionSnapshot {
  const lanUrls = isLoopbackHost(session.baseUrl) || session.baseUrl.startsWith('http://') ? getLanUrls() : [];
  return {
    sessionId: session.sessionId,
    pairingCode: session.pairingCode,
    pairingToken: session.pairingToken,
    expiresAt: session.expiresAt,
    ttlMs: Math.max(0, session.expiresAt - Date.now()),
    baseUrl: session.baseUrl,
    pairingUrl: buildPairingUrl(session.baseUrl, session.pairingCode, session.pairingToken),
    lanUrls,
    isPrivatePreview: isPrivateDevPreviewUrl(session.baseUrl),
  };
}

function sendJson(ws: WebSocket | null | undefined, message: ServerToClientMessage): void {
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(message));
  }
}

function checkRateLimit(
  ip: string,
  bucket: Map<string, number[]> = joinAttemptsByIp,
  maxPerMinute: number = MAX_JOIN_ATTEMPTS_PER_MINUTE,
): boolean {
  const now = Date.now();
  const windowStart = now - 60_000;
  const recent = (bucket.get(ip) || []).filter((ts) => ts > windowStart);
  if (recent.length >= maxPerMinute) {
    bucket.set(ip, recent);
    return false;
  }
  recent.push(now);
  bucket.set(ip, recent);
  return true;
}

function getIceConfig(): IceServerConfig {
  const stunRaw = process.env.STUN_URLS?.trim();
  const stunUrls = stunRaw
    ? stunRaw
        .split(',')
        .map((s) => s.trim())
        .filter((s) => s.startsWith('stun:') || s.startsWith('stuns:'))
    : ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'];

  const iceServers: RTCIceServer[] = [{ urls: stunUrls }];
  const turnUrl = process.env.TURN_URL?.trim();
  let hasTurn = false;

  if (turnUrl && (turnUrl.startsWith('turn:') || turnUrl.startsWith('turns:'))) {
    const turnEntry: RTCIceServer = { urls: turnUrl };
    if (process.env.TURN_USERNAME) turnEntry.username = process.env.TURN_USERNAME;
    if (process.env.TURN_CREDENTIAL) turnEntry.credential = process.env.TURN_CREDENTIAL;
    iceServers.push(turnEntry);
    hasTurn = true;
  }

  return { iceServers, hasTurn };
}

function verifyHost(sessionId: string, hostToken: string): HostSession | null {
  const session = sessions.get(sessionId);
  if (!session) return null;
  if (typeof hostToken !== 'string' || !hostToken) return null;
  if (!timingSafeMatch(session.hostTokenHash, hashToken(hostToken))) return null;
  return session;
}

function verifyReceiver(
  sessionId: string,
  receiverId: string,
  receiverToken: string,
): { session: HostSession; receiver: ReceiverRecord } | null {
  const session = sessions.get(sessionId);
  if (!session) return null;
  const receiver = session.receivers.get(receiverId);
  if (!receiver) return null;
  if (typeof receiverToken !== 'string' || !receiverToken) return null;
  if (!timingSafeMatch(receiver.receiverTokenHash, hashToken(receiverToken))) return null;
  return { session, receiver };
}

function pushToQueue(queue: ServerToClientMessage[], msg: ServerToClientMessage): void {
  if (queue.length >= MAX_QUEUE_SIZE) {
    queue.shift();
  }
  queue.push(msg);
}

function notifyHost(session: HostSession, message: ServerToClientMessage): void {
  if (session.hostWs && session.hostWs.readyState === WebSocket.OPEN) {
    sendJson(session.hostWs, message);
  } else {
    pushToQueue(session.hostQueue, message);
  }
}

function notifyReceiver(receiver: ReceiverRecord, message: ServerToClientMessage): void {
  if (receiver.ws && receiver.ws.readyState === WebSocket.OPEN) {
    sendJson(receiver.ws, message);
  } else {
    pushToQueue(receiver.queue, message);
  }
}

function scheduleSessionCleanup(session: HostSession): void {
  if (session.disconnectTimer) {
    clearTimeout(session.disconnectTimer);
  }
  session.disconnectTimer = setTimeout(() => {
    const current = sessions.get(session.sessionId);
    if (!current) return;
    const hasOpenWs = Boolean(current.hostWs && current.hostWs.readyState === WebSocket.OPEN);
    const recentlyPolled = Date.now() - current.lastHostSeenAt < HTTP_HOST_IDLE_MS;
    if (!hasOpenWs && !recentlyPolled) {
      cleanupSession(session.sessionId);
    } else if (!hasOpenWs) {
      scheduleSessionCleanup(current);
    }
  }, HOST_DISCONNECT_GRACE_MS);
  session.disconnectTimer.unref();
}

function createHostSession(
  req: http.IncomingMessage,
  hostNameRaw: unknown,
  clientOriginRaw: unknown,
  ws: WebSocket | null,
): { session: HostSession; hostToken: string } {
  const sessionId = crypto.randomBytes(12).toString('base64url');
  const hostToken = crypto.randomBytes(24).toString('base64url');
  const pairingCode = generateUniquePairingCode();
  const pairingToken = generatePairingToken();
  const expiresAt = Date.now() + PAIRING_CODE_TTL_MS;
  const hostName = sanitizeLabel(hostNameRaw, 'Laptop Transmitter', 36);
  const resolvedBaseUrl = resolveRequestBaseUrl(req, clientOriginRaw);

  const session: HostSession = {
    sessionId,
    hostTokenHash: hashToken(hostToken),
    hostName,
    pairingCode,
    pairingToken,
    expiresAt,
    hostWs: ws,
    hostQueue: [],
    lastHostSeenAt: Date.now(),
    disconnectTimer: null,
    streaming: false,
    sourceLabel: 'None',
    receivers: new Map(),
    baseUrl: resolvedBaseUrl,
  };

  sessions.set(sessionId, session);
  codeToSessionId.set(pairingCode, sessionId);

  if (!ws) {
    scheduleSessionCleanup(session);
  }

  return { session, hostToken };
}

function cleanupSession(sessionId: string): void {
  const session = sessions.get(sessionId);
  if (!session) return;
  if (session.disconnectTimer) {
    clearTimeout(session.disconnectTimer);
    session.disconnectTimer = null;
  }
  codeToSessionId.delete(session.pairingCode);
  for (const receiver of session.receivers.values()) {
    notifyReceiver(receiver, { type: 'receiver:host-disconnected' });
    if (receiver.ws) {
      const rMeta = socketMeta.get(receiver.ws);
      if (rMeta) {
        rMeta.sessionId = null;
        rMeta.receiverId = null;
      }
    }
  }
  session.receivers.clear();
  sessions.delete(sessionId);
}

// Periodically expire unused pairing codes & stale HTTP-only sessions/receivers
const cleanupTimer = setInterval(() => {
  const now = Date.now();
  for (const [code, sessionId] of codeToSessionId.entries()) {
    const session = sessions.get(sessionId);
    if (!session || session.expiresAt <= now) {
      codeToSessionId.delete(code);
    }
  }
  for (const [sessionId, session] of sessions.entries()) {
    const hostHasWs = Boolean(session.hostWs && session.hostWs.readyState === WebSocket.OPEN);
    if (!hostHasWs && now - session.lastHostSeenAt > HTTP_HOST_IDLE_MS) {
      cleanupSession(sessionId);
      continue;
    }
    for (const [receiverId, rec] of session.receivers.entries()) {
      const recHasWs = Boolean(rec.ws && rec.ws.readyState === WebSocket.OPEN);
      if (!recHasWs && now - rec.lastSeenAt > HTTP_RECEIVER_IDLE_MS) {
        session.receivers.delete(receiverId);
        notifyHost(session, {
          type: 'host:receiver-left',
          receiverId,
          reason: 'Connection timed out',
        });
      }
    }
  }
  const cutoff = now - 60_000;
  for (const [ip, times] of joinAttemptsByIp.entries()) {
    const valid = times.filter((t) => t > cutoff);
    if (valid.length === 0) joinAttemptsByIp.delete(ip);
    else joinAttemptsByIp.set(ip, valid);
  }
  for (const [ip, times] of qrRequestsByIp.entries()) {
    const valid = times.filter((t) => t > cutoff);
    if (valid.length === 0) qrRequestsByIp.delete(ip);
    else qrRequestsByIp.set(ip, valid);
  }
}, 15_000);
cleanupTimer.unref();

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', true);
app.use(express.json({ limit: '64kb' }));

app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  next();
});

app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    activeSessions: sessions.size,
    serverTime: Date.now(),
    pairingTtlMs: PAIRING_CODE_TTL_MS,
  });
});

app.get('/api/ice-config', (_req, res) => {
  res.json(getIceConfig());
});

app.get('/api/pair/validate', (req, res) => {
  const clientIp = req.ip || req.socket.remoteAddress || 'unknown';
  if (!checkRateLimit(clientIp)) {
    res.status(429).json({ valid: false, reason: 'Too many pairing checks. Try again in a moment.' });
    return;
  }

  const rawCode = typeof req.query.code === 'string' ? req.query.code.replace(/\D/g, '') : '';
  if (rawCode.length !== 6) {
    res.status(400).json({ valid: false, reason: 'Pairing code must be 6 digits.' });
    return;
  }

  const sessionId = codeToSessionId.get(rawCode);
  if (!sessionId) {
    res.status(404).json({ valid: false, reason: 'Pairing code is invalid or expired.' });
    return;
  }

  const session = sessions.get(sessionId);
  if (!session || session.expiresAt <= Date.now()) {
    codeToSessionId.delete(rawCode);
    res.status(404).json({ valid: false, reason: 'Pairing code has expired.' });
    return;
  }

  res.json({
    valid: true,
    hostName: session.hostName,
    expiresAt: session.expiresAt,
    requiresToken: false,
    streaming: session.streaming,
  });
});

app.post('/api/host/session', (req, res) => {
  const clientIp = req.ip || req.socket.remoteAddress || 'unknown';
  if (!checkRateLimit(clientIp)) {
    res.status(429).json({ error: 'Too many session requests. Please wait a moment.' });
    return;
  }
  const body = req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
  const { session, hostToken } = createHostSession(req, body.hostName, body.clientOrigin, null);
  res.json({
    session: toSnapshot(session),
    hostToken,
    serverTime: Date.now(),
  });
});

app.post('/api/host/regenerate', (req, res) => {
  const clientIp = req.ip || req.socket.remoteAddress || 'unknown';
  if (!checkRateLimit(clientIp)) {
    res.status(429).json({ error: 'Too many refresh requests. Please wait a moment.' });
    return;
  }
  const body = req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
  const sessionId = typeof body.sessionId === 'string' ? body.sessionId : '';
  const hostToken = typeof body.hostToken === 'string' ? body.hostToken : '';
  const session = verifyHost(sessionId, hostToken);
  if (!session) {
    res.status(401).json({ error: 'Session expired. Creating a new pairing code.' });
    return;
  }
  codeToSessionId.delete(session.pairingCode);
  session.pairingCode = generateUniquePairingCode();
  session.pairingToken = generatePairingToken();
  session.expiresAt = Date.now() + PAIRING_CODE_TTL_MS;
  if (body.clientOrigin) {
    session.baseUrl = resolveRequestBaseUrl(req, body.clientOrigin);
  }
  codeToSessionId.set(session.pairingCode, session.sessionId);
  session.lastHostSeenAt = Date.now();
  res.json({
    session: toSnapshot(session),
    serverTime: Date.now(),
  });
});

// Pure HTTPS Signaling Endpoints (zero WebSocket dependency — works on preview AND published Cloud Run!)
app.post('/api/host/poll', (req, res) => {
  const body = req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
  const session = verifyHost(
    typeof body.sessionId === 'string' ? body.sessionId : '',
    typeof body.hostToken === 'string' ? body.hostToken : '',
  );
  if (!session) {
    res.status(401).json({ error: 'SESSION_EXPIRED' });
    return;
  }
  session.lastHostSeenAt = Date.now();
  const events = session.hostQueue.splice(0, session.hostQueue.length);
  res.json({
    events,
    streaming: session.streaming,
    serverTime: Date.now(),
  });
});

app.post('/api/host/action', (req, res) => {
  const body = req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
  const session = verifyHost(
    typeof body.sessionId === 'string' ? body.sessionId : '',
    typeof body.hostToken === 'string' ? body.hostToken : '',
  );
  if (!session) {
    res.status(401).json({ error: 'SESSION_EXPIRED' });
    return;
  }
  session.lastHostSeenAt = Date.now();
  const action = typeof body.action === 'string' ? body.action : '';
  const receiverId = typeof body.receiverId === 'string' ? body.receiverId : '';

  if (action === 'approve') {
    const rec = session.receivers.get(receiverId);
    if (!rec) {
      res.status(404).json({ error: 'Device is no longer waiting.' });
      return;
    }
    rec.approved = true;
    notifyReceiver(rec, {
      type: 'receiver:approved',
      sessionId: session.sessionId,
      hostName: session.hostName,
      receiverId: rec.receiverId,
      streaming: session.streaming,
      sourceLabel: session.sourceLabel,
    });
    res.json({ ok: true, receiverId: rec.receiverId });
    return;
  }

  if (action === 'decline') {
    const rec = session.receivers.get(receiverId);
    if (rec) {
      session.receivers.delete(receiverId);
      notifyReceiver(rec, {
        type: 'receiver:declined',
        reason: 'The host declined this connection request.',
      });
      if (rec.ws) {
        const rMeta = socketMeta.get(rec.ws);
        if (rMeta) {
          rMeta.sessionId = null;
          rMeta.receiverId = null;
        }
      }
    }
    res.json({ ok: true });
    return;
  }

  if (action === 'kick') {
    const rec = session.receivers.get(receiverId);
    if (rec) {
      session.receivers.delete(receiverId);
      notifyReceiver(rec, {
        type: 'receiver:kicked',
        reason: 'Disconnected by host.',
      });
      if (rec.ws) {
        const rMeta = socketMeta.get(rec.ws);
        if (rMeta) {
          rMeta.sessionId = null;
          rMeta.receiverId = null;
        }
      }
    }
    res.json({ ok: true });
    return;
  }

  if (action === 'stream-status') {
    session.streaming = Boolean(body.streaming);
    session.sourceLabel = sanitizeLabel(
      body.sourceLabel,
      session.streaming ? 'Live Audio' : 'None',
      40,
    );
    for (const rec of session.receivers.values()) {
      if (rec.approved) {
        notifyReceiver(rec, {
          type: 'receiver:host-status',
          streaming: session.streaming,
          sourceLabel: session.sourceLabel,
        });
      }
    }
    res.json({ ok: true });
    return;
  }

  if (action === 'close') {
    cleanupSession(session.sessionId);
    res.json({ ok: true });
    return;
  }

  res.status(400).json({ error: 'Unknown action.' });
});

app.post('/api/host/signal', (req, res) => {
  const body = req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
  const session = verifyHost(
    typeof body.sessionId === 'string' ? body.sessionId : '',
    typeof body.hostToken === 'string' ? body.hostToken : '',
  );
  if (!session) {
    res.status(401).json({ error: 'SESSION_EXPIRED' });
    return;
  }
  session.lastHostSeenAt = Date.now();
  const targetId = typeof body.targetId === 'string' ? body.targetId : '';
  const target = session.receivers.get(targetId);
  if (!target || !target.approved) {
    res.status(404).json({ error: 'Target receiver not found or not approved.' });
    return;
  }
  const payload = body.payload as {
    kind: 'offer' | 'answer' | 'ice-candidate';
    sdp?: RTCSessionDescriptionInit;
    candidate?: RTCIceCandidateInit;
  };
  if (
    !payload ||
    (payload.kind !== 'offer' && payload.kind !== 'answer' && payload.kind !== 'ice-candidate')
  ) {
    res.status(400).json({ error: 'Invalid signal payload.' });
    return;
  }
  notifyReceiver(target, {
    type: 'signal:relay',
    fromId: 'host',
    payload,
  });
  res.json({ ok: true });
});

app.post('/api/receiver/join', (req, res) => {
  const clientIp = req.ip || req.socket.remoteAddress || 'unknown';
  if (!checkRateLimit(clientIp)) {
    res.status(429).json({ error: 'Too many join attempts. Please wait a minute.' });
    return;
  }
  const body = req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
  const cleanCode = typeof body.pairingCode === 'string' ? body.pairingCode.replace(/\D/g, '') : '';
  if (cleanCode.length !== 6) {
    res.status(400).json({ error: 'Please enter a valid 6-digit pairing code.' });
    return;
  }
  const sessionId = codeToSessionId.get(cleanCode);
  const session = sessionId ? sessions.get(sessionId) : undefined;
  if (!session || session.expiresAt <= Date.now()) {
    if (sessionId) codeToSessionId.delete(cleanCode);
    res.status(404).json({ error: 'Pairing code is invalid or expired. Check the code on your laptop.' });
    return;
  }
  if (typeof body.pairingToken === 'string' && body.pairingToken.trim()) {
    if (!timingSafeMatch(session.pairingToken, body.pairingToken.trim())) {
      res.status(403).json({ error: 'QR link expired. Type the 6-digit code shown on your laptop.' });
      return;
    }
  }
  if (session.receivers.size >= MAX_RECEIVERS_PER_SESSION) {
    res.status(409).json({ error: `This host reached the ${MAX_RECEIVERS_PER_SESSION}-device limit.` });
    return;
  }

  const receiverId = crypto.randomBytes(10).toString('base64url');
  const receiverToken = crypto.randomBytes(20).toString('base64url');
  const deviceName = sanitizeLabel(body.deviceName, 'Mobile Receiver', 36);
  const userAgentSummary = sanitizeLabel(body.userAgentSummary, 'Browser', 36);

  const rec: ReceiverRecord = {
    receiverId,
    receiverTokenHash: hashToken(receiverToken),
    deviceName,
    userAgentSummary,
    joinedAt: Date.now(),
    approved: false,
    ws: null,
    queue: [],
    lastSeenAt: Date.now(),
  };
  session.receivers.set(receiverId, rec);

  const info: ReceiverInfo = {
    receiverId,
    deviceName,
    userAgentSummary,
    joinedAt: rec.joinedAt,
    approved: false,
  };
  notifyHost(session, { type: 'host:receiver-request', receiver: info });

  res.json({
    sessionId: session.sessionId,
    receiverId,
    receiverToken,
    hostName: session.hostName,
    streaming: session.streaming,
    serverTime: Date.now(),
  });
});

app.post('/api/receiver/poll', (req, res) => {
  const body = req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
  const verified = verifyReceiver(
    typeof body.sessionId === 'string' ? body.sessionId : '',
    typeof body.receiverId === 'string' ? body.receiverId : '',
    typeof body.receiverToken === 'string' ? body.receiverToken : '',
  );
  if (!verified) {
    res.status(401).json({ error: 'DISCONNECTED' });
    return;
  }
  verified.receiver.lastSeenAt = Date.now();
  const events = verified.receiver.queue.splice(0, verified.receiver.queue.length);
  res.json({
    events,
    streaming: verified.session.streaming,
    serverTime: Date.now(),
  });
});

app.post('/api/receiver/signal', (req, res) => {
  const body = req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
  const verified = verifyReceiver(
    typeof body.sessionId === 'string' ? body.sessionId : '',
    typeof body.receiverId === 'string' ? body.receiverId : '',
    typeof body.receiverToken === 'string' ? body.receiverToken : '',
  );
  if (!verified || !verified.receiver.approved) {
    res.status(401).json({ error: 'UNAUTHORIZED' });
    return;
  }
  verified.receiver.lastSeenAt = Date.now();
  const payload = body.payload as {
    kind: 'offer' | 'answer' | 'ice-candidate';
    sdp?: RTCSessionDescriptionInit;
    candidate?: RTCIceCandidateInit;
  };
  if (
    !payload ||
    (payload.kind !== 'offer' && payload.kind !== 'answer' && payload.kind !== 'ice-candidate')
  ) {
    res.status(400).json({ error: 'Invalid signal payload.' });
    return;
  }
  notifyHost(verified.session, {
    type: 'signal:relay',
    fromId: verified.receiver.receiverId,
    payload,
  });
  res.json({ ok: true });
});

app.post('/api/receiver/leave', (req, res) => {
  const body = req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
  const verified = verifyReceiver(
    typeof body.sessionId === 'string' ? body.sessionId : '',
    typeof body.receiverId === 'string' ? body.receiverId : '',
    typeof body.receiverToken === 'string' ? body.receiverToken : '',
  );
  if (verified) {
    verified.session.receivers.delete(verified.receiver.receiverId);
    notifyHost(verified.session, {
      type: 'host:receiver-left',
      receiverId: verified.receiver.receiverId,
      reason: 'Disconnected',
    });
  }
  res.json({ ok: true });
});

app.get('/api/qr.png', async (req, res) => {
  const clientIp = req.ip || req.socket.remoteAddress || 'unknown';
  if (!checkRateLimit(clientIp, qrRequestsByIp, MAX_QR_REQUESTS_PER_MINUTE)) {
    res.status(429).send('Too many QR requests.');
    return;
  }

  const pair = typeof req.query.pair === 'string' ? req.query.pair.replace(/\D/g, '') : '';
  const token = typeof req.query.t === 'string' ? req.query.t.trim() : '';
  const rawBase = typeof req.query.base === 'string' ? req.query.base.trim() : '';

  if (pair.length !== 6) {
    res.status(400).send('Invalid pairing code.');
    return;
  }
  if (token && !/^[A-Za-z0-9_-]{8,64}$/.test(token)) {
    res.status(400).send('Invalid pairing token.');
    return;
  }

  let baseUrl = resolveRequestBaseUrl(req);
  if (rawBase) {
    const safeOrigin = sanitizeClientOrigin(rawBase);
    if (!safeOrigin) {
      res.status(400).send('Invalid base URL.');
      return;
    }
    baseUrl = safeOrigin;
  }

  let url: URL;
  try {
    url = new URL(baseUrl);
  } catch {
    res.status(400).send('Invalid base URL.');
    return;
  }
  url.searchParams.set('role', 'receiver');
  url.searchParams.set('pair', pair);
  if (token) {
    url.searchParams.set('t', token);
  }

  try {
    const png = await QRCode.toBuffer(url.toString(), {
      type: 'png',
      width: 400,
      margin: 4,
      errorCorrectionLevel: 'M',
      color: { dark: '#000000', light: '#FFFFFF' },
    });
    res.setHeader('Content-Type', 'image/png');
    res.setHeader('Cache-Control', 'no-store');
    res.send(png);
  } catch {
    res.status(500).send('Failed to generate QR image.');
  }
});

const server = http.createServer(app);
const wss = new WebSocketServer({
  server,
  path: '/ws',
  maxPayload: WS_MAX_PAYLOAD,
});

// Keep WebSockets alive through Cloud Run and HTTPS reverse proxies
const heartbeatTimer = setInterval(() => {
  for (const client of wss.clients) {
    if (client.readyState === WebSocket.OPEN) {
      client.ping();
    }
  }
}, 20_000);
heartbeatTimer.unref();

wss.on('connection', (ws, req) => {
  const forwardedFor = req.headers['x-forwarded-for'];
  const ip =
    typeof forwardedFor === 'string'
      ? forwardedFor.split(',')[0].trim()
      : req.socket.remoteAddress || 'unknown';

  socketMeta.set(ws, {
    role: null,
    sessionId: null,
    receiverId: null,
    ip,
  });

  ws.on('message', (raw) => {
    let msg: ClientToServerMessage;
    try {
      const parsed = JSON.parse(raw.toString('utf8'));
      if (!parsed || typeof parsed !== 'object' || typeof parsed.type !== 'string') {
        sendJson(ws, { type: 'error', code: 'BAD_MESSAGE', message: 'Invalid signaling message.' });
        return;
      }
      msg = parsed as ClientToServerMessage;
    } catch {
      sendJson(ws, { type: 'error', code: 'BAD_JSON', message: 'Malformed JSON payload.' });
      return;
    }

    const meta = socketMeta.get(ws);
    if (!meta) return;

    switch (msg.type) {
      case 'sync:ping': {
        sendJson(ws, {
          type: 'sync:pong',
          clientSentAt: typeof msg.clientSentAt === 'number' ? msg.clientSentAt : Date.now(),
          serverTime: Date.now(),
        });
        break;
      }

      case 'host:create': {
        if (meta.role === 'host' && meta.sessionId) {
          const prev = sessions.get(meta.sessionId);
          if (prev && prev.hostWs === ws) {
            cleanupSession(meta.sessionId);
          }
        }
        const { session, hostToken } = createHostSession(req, msg.hostName, msg.clientOrigin, ws);

        meta.role = 'host';
        meta.sessionId = session.sessionId;
        meta.receiverId = null;

        sendJson(ws, {
          type: 'host:created',
          session: toSnapshot(session),
          hostToken,
          serverTime: Date.now(),
        });
        break;
      }

      case 'host:bind': {
        const session = verifyHost(msg.sessionId, msg.hostToken);
        if (!session) {
          sendJson(ws, {
            type: 'error',
            code: 'SESSION_EXPIRED',
            message: 'Session expired. Creating a fresh pairing code.',
          });
          return;
        }
        if (session.disconnectTimer) {
          clearTimeout(session.disconnectTimer);
          session.disconnectTimer = null;
        }
        if (session.hostWs && session.hostWs !== ws) {
          const oldMeta = socketMeta.get(session.hostWs);
          if (oldMeta) {
            oldMeta.sessionId = null;
            oldMeta.role = null;
          }
          try {
            session.hostWs.close();
          } catch {
            // ignore
          }
        }
        session.hostWs = ws;
        if (msg.clientOrigin) {
          session.baseUrl = resolveRequestBaseUrl(req, msg.clientOrigin);
        }
        meta.role = 'host';
        meta.sessionId = session.sessionId;
        meta.receiverId = null;

        const receivers: ReceiverInfo[] = Array.from(session.receivers.values()).map((rec) => ({
          receiverId: rec.receiverId,
          deviceName: rec.deviceName,
          userAgentSummary: rec.userAgentSummary,
          joinedAt: rec.joinedAt,
          approved: rec.approved,
        }));

        sendJson(ws, {
          type: 'host:bound',
          session: toSnapshot(session),
          serverTime: Date.now(),
          receivers,
        });
        break;
      }

      case 'host:regenerate': {
        const session = verifyHost(msg.sessionId, msg.hostToken);
        if (!session) {
          sendJson(ws, { type: 'error', code: 'UNAUTHORIZED', message: 'Invalid host credentials.' });
          return;
        }
        codeToSessionId.delete(session.pairingCode);
        session.pairingCode = generateUniquePairingCode();
        session.pairingToken = generatePairingToken();
        session.expiresAt = Date.now() + PAIRING_CODE_TTL_MS;
        if (msg.clientOrigin) {
          session.baseUrl = resolveRequestBaseUrl(req, msg.clientOrigin);
        }
        codeToSessionId.set(session.pairingCode, session.sessionId);

        sendJson(ws, {
          type: 'host:regenerated',
          session: toSnapshot(session),
        });
        break;
      }

      case 'host:approve': {
        const session = verifyHost(msg.sessionId, msg.hostToken);
        if (!session) {
          sendJson(ws, { type: 'error', code: 'UNAUTHORIZED', message: 'Invalid host credentials.' });
          return;
        }
        const receiver = session.receivers.get(msg.receiverId);
        if (!receiver) {
          sendJson(ws, { type: 'error', code: 'NOT_FOUND', message: 'Receiver is no longer waiting.' });
          return;
        }
        receiver.approved = true;
        sendJson(ws, { type: 'host:receiver-approved', receiverId: receiver.receiverId });
        notifyReceiver(receiver, {
          type: 'receiver:approved',
          sessionId: session.sessionId,
          hostName: session.hostName,
          receiverId: receiver.receiverId,
          streaming: session.streaming,
          sourceLabel: session.sourceLabel,
        });
        break;
      }

      case 'host:decline': {
        const session = verifyHost(msg.sessionId, msg.hostToken);
        if (!session) return;
        const receiver = session.receivers.get(msg.receiverId);
        if (!receiver) return;
        session.receivers.delete(msg.receiverId);
        notifyReceiver(receiver, {
          type: 'receiver:declined',
          reason: 'The host declined this connection request.',
        });
        if (receiver.ws) {
          const rMeta = socketMeta.get(receiver.ws);
          if (rMeta) {
            rMeta.sessionId = null;
            rMeta.receiverId = null;
          }
        }
        break;
      }

      case 'host:kick': {
        const session = verifyHost(msg.sessionId, msg.hostToken);
        if (!session) return;
        const receiver = session.receivers.get(msg.receiverId);
        if (!receiver) return;
        session.receivers.delete(msg.receiverId);
        notifyReceiver(receiver, {
          type: 'receiver:kicked',
          reason: 'Disconnected by host.',
        });
        sendJson(ws, {
          type: 'host:receiver-left',
          receiverId: msg.receiverId,
          reason: 'Removed by host',
        });
        if (receiver.ws) {
          const rMeta = socketMeta.get(receiver.ws);
          if (rMeta) {
            rMeta.sessionId = null;
            rMeta.receiverId = null;
          }
        }
        break;
      }

      case 'host:stream-status': {
        const session = verifyHost(msg.sessionId, msg.hostToken);
        if (!session) return;
        session.streaming = Boolean(msg.streaming);
        session.sourceLabel = sanitizeLabel(msg.sourceLabel, 'Live Audio', 40);
        for (const receiver of session.receivers.values()) {
          if (receiver.approved) {
            notifyReceiver(receiver, {
              type: 'receiver:host-status',
              streaming: session.streaming,
              sourceLabel: session.sourceLabel,
            });
          }
        }
        break;
      }

      case 'receiver:join': {
        if (!checkRateLimit(meta.ip)) {
          sendJson(ws, {
            type: 'receiver:declined',
            reason: 'Too many join attempts. Please wait a minute.',
          });
          return;
        }
        const cleanCode =
          typeof msg.pairingCode === 'string' ? msg.pairingCode.replace(/\D/g, '') : '';
        if (cleanCode.length !== 6) {
          sendJson(ws, {
            type: 'receiver:declined',
            reason: 'Please enter a valid 6-digit pairing code.',
          });
          return;
        }
        const sessionId = codeToSessionId.get(cleanCode);
        const session = sessionId ? sessions.get(sessionId) : undefined;
        if (!session || session.expiresAt <= Date.now()) {
          if (sessionId) codeToSessionId.delete(cleanCode);
          sendJson(ws, {
            type: 'receiver:declined',
            reason: 'Pairing code is invalid or expired.',
          });
          return;
        }
        if (msg.pairingToken && !timingSafeMatch(session.pairingToken, String(msg.pairingToken))) {
          sendJson(ws, {
            type: 'receiver:declined',
            reason: 'QR pairing token has expired. Rescan the latest QR code.',
          });
          return;
        }
        if (session.receivers.size >= MAX_RECEIVERS_PER_SESSION) {
          sendJson(ws, {
            type: 'receiver:declined',
            reason: `This host reached the ${MAX_RECEIVERS_PER_SESSION}-receiver limit.`,
          });
          return;
        }

        // Remove previous association if re-joining
        if (meta.role === 'receiver' && meta.sessionId && meta.receiverId) {
          const prev = sessions.get(meta.sessionId);
          if (prev) {
            prev.receivers.delete(meta.receiverId);
            notifyHost(prev, { type: 'host:receiver-left', receiverId: meta.receiverId });
          }
        }

        const receiverId = crypto.randomBytes(10).toString('base64url');
        const receiverToken = crypto.randomBytes(20).toString('base64url');
        const deviceName = sanitizeLabel(msg.deviceName, 'Mobile Receiver', 36);
        const userAgentSummary = sanitizeLabel(msg.userAgentSummary, 'Browser', 36);

        const rec: ReceiverRecord = {
          receiverId,
          receiverTokenHash: hashToken(receiverToken),
          deviceName,
          userAgentSummary,
          joinedAt: Date.now(),
          approved: false,
          ws,
          queue: [],
          lastSeenAt: Date.now(),
        };
        session.receivers.set(receiverId, rec);
        meta.role = 'receiver';
        meta.sessionId = session.sessionId;
        meta.receiverId = receiverId;

        const info: ReceiverInfo = {
          receiverId,
          deviceName,
          userAgentSummary,
          joinedAt: rec.joinedAt,
          approved: false,
        };

        sendJson(ws, {
          type: 'receiver:waiting',
          sessionId: session.sessionId,
          hostName: session.hostName,
          receiverId,
        });
        notifyHost(session, { type: 'host:receiver-request', receiver: info });
        break;
      }

      case 'receiver:leave': {
        if (meta.role === 'receiver' && meta.sessionId && meta.receiverId) {
          const session = sessions.get(meta.sessionId);
          if (session) {
            session.receivers.delete(meta.receiverId);
            notifyHost(session, {
              type: 'host:receiver-left',
              receiverId: meta.receiverId,
              reason: 'Disconnected',
            });
          }
          meta.sessionId = null;
          meta.receiverId = null;
        }
        break;
      }

      case 'signal:relay': {
        if (!meta.sessionId) return;
        const session = sessions.get(meta.sessionId);
        if (!session) return;

        if (meta.role === 'host') {
          const target = session.receivers.get(msg.targetId);
          if (!target || !target.approved) return;
          notifyReceiver(target, {
            type: 'signal:relay',
            fromId: 'host',
            payload: msg.payload,
          });
        } else if (meta.role === 'receiver' && meta.receiverId) {
          const sender = session.receivers.get(meta.receiverId);
          if (!sender || !sender.approved) return;
          notifyHost(session, {
            type: 'signal:relay',
            fromId: meta.receiverId,
            payload: msg.payload,
          });
        }
        break;
      }

      default:
        break;
    }
  });

  ws.on('close', () => {
    const meta = socketMeta.get(ws);
    if (!meta) return;
    if (meta.role === 'host' && meta.sessionId) {
      const session = sessions.get(meta.sessionId);
      if (session && session.hostWs === ws) {
        session.hostWs = null;
        scheduleSessionCleanup(session);
      }
    } else if (meta.role === 'receiver' && meta.sessionId && meta.receiverId) {
      const session = sessions.get(meta.sessionId);
      if (session && session.receivers.has(meta.receiverId)) {
        session.receivers.delete(meta.receiverId);
        notifyHost(session, {
          type: 'host:receiver-left',
          receiverId: meta.receiverId,
          reason: 'Connection lost',
        });
      }
    }
  });
});

async function start(): Promise<void> {
  if (!IS_PROD && fs.existsSync(path.resolve(__dirname, 'vite.config.ts'))) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`SoundLink server listening on http://localhost:${PORT}`);
  });
}

start().catch((err) => {
  console.error('Failed to start SoundLink server:', err);
  process.exit(1);
});
