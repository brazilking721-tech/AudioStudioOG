export type QualityMode = 'low-latency' | 'balanced' | 'high-quality';

export type AudioSourceKind = 'system' | 'tab' | 'input' | 'file' | 'tone';

export interface QualityPreset {
  id: QualityMode;
  label: string;
  description: string;
  bitrateBps: number;
  ptimeMs: number;
  jitterBufferTargetMs: number;
  stereo: boolean;
}

export const QUALITY_PRESETS: Record<QualityMode, QualityPreset> = {
  'low-latency': {
    id: 'low-latency',
    label: 'Low latency',
    description: 'Fastest response for games and live movies',
    bitrateBps: 64_000,
    ptimeMs: 10,
    jitterBufferTargetMs: 20,
    stereo: true,
  },
  balanced: {
    id: 'balanced',
    label: 'Balanced',
    description: 'Best mix of stability and clarity on Wi-Fi',
    bitrateBps: 128_000,
    ptimeMs: 20,
    jitterBufferTargetMs: 50,
    stereo: true,
  },
  'high-quality': {
    id: 'high-quality',
    label: 'High quality',
    description: 'Full-range stereo Opus for music and lectures',
    bitrateBps: 256_000,
    ptimeMs: 20,
    jitterBufferTargetMs: 80,
    stereo: true,
  },
};

export interface ReceiverInfo {
  receiverId: string;
  deviceName: string;
  userAgentSummary: string;
  joinedAt: number;
  approved: boolean;
}

export interface PeerTelemetry {
  connectionState: RTCPeerConnectionState | 'awaiting-approval';
  iceConnectionState: RTCIceConnectionState;
  rttMs: number | null;
  jitterMs: number | null;
  bitrateKbps: number | null;
  packetsLost: number | null;
  packetsReceivedOrSent: number | null;
  codec: string | null;
  candidateType: string | null;
  clockOffsetMs: number | null;
  dcOpen: boolean;
  updatedAt: number;
}

export interface ReceiverControlState {
  volume: number; // 0 to 1.5 (150%)
  muted: boolean;
  syncOffsetMs: number; // 0 to 500 ms manual delay trim
  qualityMode: QualityMode;
  masterVolume: number; // 0 to 1.5
  masterMuted: boolean;
  streaming: boolean;
}

export interface StudioEqSettings {
  bands: [number, number, number, number, number]; // dB -12..+12 for 60, 250, 1k, 4k, 12k
  bassGainDb: number; // -6..+12
  trebleGainDb: number; // -6..+12
  boostDb: number; // 0..+12 (protected by DynamicsCompressor limiter)
  noiseReduction: boolean;
  limiterEnabled: boolean;
  localMonitor: boolean;
  masterVolume: number; // 0..1.5
  masterMuted: boolean;
  qualityMode: QualityMode;
}

export const EQ_FREQUENCIES = [60, 250, 1000, 4000, 12000] as const;

export const DEFAULT_STUDIO_SETTINGS: StudioEqSettings = {
  bands: [0, 0, 0, 0, 0],
  bassGainDb: 0,
  trebleGainDb: 0,
  boostDb: 0,
  noiseReduction: false,
  limiterEnabled: true,
  localMonitor: false,
  masterVolume: 1,
  masterMuted: false,
  qualityMode: 'balanced',
};

export interface HostSessionSnapshot {
  sessionId: string;
  pairingCode: string;
  pairingToken: string;
  expiresAt: number;
  ttlMs?: number;
  pairingUrl: string;
  baseUrl?: string;
  lanUrls?: string[];
  isPrivatePreview?: boolean;
}

export interface IceServerConfig {
  iceServers: RTCIceServer[];
  hasTurn: boolean;
}

// WebSocket signaling message contracts
export type ClientToServerMessage =
  | { type: 'host:create'; hostName?: string; clientOrigin?: string }
  | { type: 'host:bind'; sessionId: string; hostToken: string; clientOrigin?: string }
  | { type: 'host:regenerate'; sessionId: string; hostToken: string; clientOrigin?: string }
  | { type: 'host:approve'; sessionId: string; hostToken: string; receiverId: string }
  | { type: 'host:decline'; sessionId: string; hostToken: string; receiverId: string }
  | { type: 'host:kick'; sessionId: string; hostToken: string; receiverId: string }
  | { type: 'host:stream-status'; sessionId: string; hostToken: string; streaming: boolean; sourceLabel: string }
  | { type: 'receiver:join'; pairingCode: string; pairingToken?: string; deviceName: string; userAgentSummary: string }
  | { type: 'receiver:leave' }
  | {
      type: 'signal:relay';
      targetId: string;
      payload: {
        kind: 'offer' | 'answer' | 'ice-candidate';
        sdp?: RTCSessionDescriptionInit;
        candidate?: RTCIceCandidateInit;
      };
    }
  | { type: 'sync:ping'; clientSentAt: number };

export type ServerToClientMessage =
  | { type: 'host:created'; session: HostSessionSnapshot; hostToken: string; serverTime: number }
  | { type: 'host:bound'; session: HostSessionSnapshot; serverTime: number; receivers: ReceiverInfo[] }
  | { type: 'host:regenerated'; session: HostSessionSnapshot }
  | { type: 'host:receiver-request'; receiver: ReceiverInfo }
  | { type: 'host:receiver-approved'; receiverId: string }
  | { type: 'host:receiver-left'; receiverId: string; reason?: string }
  | { type: 'receiver:waiting'; sessionId: string; hostName: string; receiverId: string }
  | { type: 'receiver:approved'; sessionId: string; hostName: string; receiverId: string; streaming: boolean; sourceLabel: string }
  | { type: 'receiver:declined'; reason: string }
  | { type: 'receiver:kicked'; reason: string }
  | { type: 'receiver:host-status'; streaming: boolean; sourceLabel: string }
  | { type: 'receiver:host-disconnected' }
  | {
      type: 'signal:relay';
      fromId: string;
      payload: {
        kind: 'offer' | 'answer' | 'ice-candidate';
        sdp?: RTCSessionDescriptionInit;
        candidate?: RTCIceCandidateInit;
      };
    }
  | { type: 'sync:pong'; clientSentAt: number; serverTime: number }
  | { type: 'error'; code: string; message: string };

// WebRTC DataChannel messages (host <-> receiver low-latency control plane)
export type DataChannelMessage =
  | { type: 'control:update'; state: Partial<ReceiverControlState> }
  | { type: 'dc:ping'; sentAt: number }
  | { type: 'dc:pong'; sentAt: number; receivedAt: number }
  | { type: 'receiver:telemetry'; rttMs: number | null; jitterMs: number | null; packetsLost: number | null; bitrateKbps: number | null; codec: string | null; candidateType: string | null; audioPlaying: boolean }
  | { type: 'receiver:name'; deviceName: string };
