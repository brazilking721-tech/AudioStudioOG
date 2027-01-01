import {
  QUALITY_PRESETS,
  type DataChannelMessage,
  type PeerTelemetry,
  type QualityMode,
  type ReceiverControlState,
} from '../types/protocol';

/**
 * Tunes the Opus fmtp line in an SDP string for the chosen SoundLink quality mode.
 * Safe no-op if Opus isn't present in the SDP.
 */
export function tuneOpusSdp(sdp: string, qualityMode: QualityMode): string {
  const preset = QUALITY_PRESETS[qualityMode];
  const lines = sdp.split('\r\n');
  const rtpmapIndex = lines.findIndex((line) => /^a=rtpmap:\d+ opus\/48000/i.test(line));
  if (rtpmapIndex === -1) return sdp;

  const match = lines[rtpmapIndex].match(/^a=rtpmap:(\d+) opus\/48000/i);
  if (!match) return sdp;
  const payloadType = match[1];

  const desiredParams: Record<string, string> = {
    minptime: String(preset.ptimeMs),
    ptime: String(preset.ptimeMs),
    useinbandfec: '1',
    usedtx: '0',
    stereo: preset.stereo ? '1' : '0',
    'sprop-stereo': preset.stereo ? '1' : '0',
    maxaveragebitrate: String(preset.bitrateBps),
    cbr: qualityMode === 'high-quality' ? '0' : '0',
  };

  const fmtpIndex = lines.findIndex((line) =>
    line.startsWith(`a=fmtp:${payloadType} `),
  );

  if (fmtpIndex !== -1) {
    const existing = lines[fmtpIndex].slice(`a=fmtp:${payloadType} `.length);
    const paramMap = new Map<string, string>();
    for (const part of existing.split(';')) {
      const trimmed = part.trim();
      if (!trimmed) continue;
      const eq = trimmed.indexOf('=');
      if (eq === -1) continue;
      paramMap.set(trimmed.slice(0, eq).trim(), trimmed.slice(eq + 1).trim());
    }
    for (const [k, v] of Object.entries(desiredParams)) {
      paramMap.set(k, v);
    }
    const merged = Array.from(paramMap.entries())
      .map(([k, v]) => `${k}=${v}`)
      .join(';');
    lines[fmtpIndex] = `a=fmtp:${payloadType} ${merged}`;
  } else {
    const paramsStr = Object.entries(desiredParams)
      .map(([k, v]) => `${k}=${v}`)
      .join(';');
    lines.splice(rtpmapIndex + 1, 0, `a=fmtp:${payloadType} ${paramsStr}`);
  }

  return lines.join('\r\n');
}

export async function applySenderQualityParams(
  sender: RTCRtpSender,
  qualityMode: QualityMode,
  adaptiveMultiplier = 1,
): Promise<void> {
  if (!sender.getParameters || !sender.setParameters) return;
  try {
    const params = sender.getParameters();
    if (!params.encodings || params.encodings.length === 0) {
      params.encodings = [{}];
    }
    const baseBitrate = QUALITY_PRESETS[qualityMode].bitrateBps;
    const targetBitrate = Math.max(24_000, Math.round(baseBitrate * adaptiveMultiplier));
    params.encodings[0].maxBitrate = targetBitrate;
    params.encodings[0].priority = 'high';
    params.encodings[0].networkPriority = 'high';
    await sender.setParameters(params);
  } catch {
    // Some browsers reject optional RTP encoding hints; safe to continue.
  }
}

export interface StatsSnapshotState {
  prevBytes: number;
  prevTimestamp: number;
}

export async function readPeerStats(
  pc: RTCPeerConnection,
  direction: 'outbound' | 'inbound',
  prev: StatsSnapshotState,
): Promise<{ telemetry: Partial<PeerTelemetry>; nextState: StatsSnapshotState }> {
  const report = await pc.getStats();
  let rttMs: number | null = null;
  let jitterMs: number | null = null;
  let packetsLost: number | null = null;
  let packetsCount: number | null = null;
  let bitrateKbps: number | null = null;
  let codecId: string | null = null;
  let codec: string | null = null;
  let candidateType: string | null = null;
  let nextState = { ...prev };

  const codecs = new Map<string, string>();
  const localCandidates = new Map<string, string>();
  let selectedLocalCandidateId: string | null = null;

  report.forEach((stat) => {
    if (stat.type === 'codec' && typeof stat.mimeType === 'string') {
      codecs.set(stat.id, stat.mimeType);
    }
    if (stat.type === 'local-candidate' && typeof stat.candidateType === 'string') {
      localCandidates.set(stat.id, stat.candidateType);
    }
    if (stat.type === 'candidate-pair' && stat.state === 'succeeded') {
      if (stat.nominated || selectedLocalCandidateId === null) {
        if (typeof stat.currentRoundTripTime === 'number') {
          rttMs = Math.round(stat.currentRoundTripTime * 10000) / 10;
        }
        if (typeof stat.localCandidateId === 'string') {
          selectedLocalCandidateId = stat.localCandidateId;
        }
      }
    }
    if (
      direction === 'outbound' &&
      stat.type === 'outbound-rtp' &&
      stat.kind === 'audio'
    ) {
      if (typeof stat.codecId === 'string') codecId = stat.codecId;
      if (typeof stat.packetsSent === 'number') packetsCount = stat.packetsSent;
      if (typeof stat.bytesSent === 'number' && typeof stat.timestamp === 'number') {
        if (prev.prevTimestamp > 0 && stat.timestamp > prev.prevTimestamp) {
          const deltaBytes = stat.bytesSent - prev.prevBytes;
          const deltaSec = (stat.timestamp - prev.prevTimestamp) / 1000;
          if (deltaBytes >= 0 && deltaSec > 0) {
            bitrateKbps = Math.round(((deltaBytes * 8) / deltaSec) / 1000);
          }
        }
        nextState = { prevBytes: stat.bytesSent, prevTimestamp: stat.timestamp };
      }
    }
    if (
      direction === 'inbound' &&
      stat.type === 'inbound-rtp' &&
      stat.kind === 'audio'
    ) {
      if (typeof stat.codecId === 'string') codecId = stat.codecId;
      if (typeof stat.packetsReceived === 'number') packetsCount = stat.packetsReceived;
      if (typeof stat.packetsLost === 'number') packetsLost = stat.packetsLost;
      if (typeof stat.jitter === 'number') {
        jitterMs = Math.round(stat.jitter * 10000) / 10;
      }
      if (typeof stat.bytesReceived === 'number' && typeof stat.timestamp === 'number') {
        if (prev.prevTimestamp > 0 && stat.timestamp > prev.prevTimestamp) {
          const deltaBytes = stat.bytesReceived - prev.prevBytes;
          const deltaSec = (stat.timestamp - prev.prevTimestamp) / 1000;
          if (deltaBytes >= 0 && deltaSec > 0) {
            bitrateKbps = Math.round(((deltaBytes * 8) / deltaSec) / 1000);
          }
        }
        nextState = { prevBytes: stat.bytesReceived, prevTimestamp: stat.timestamp };
      }
    }
    if (direction === 'outbound' && stat.type === 'remote-inbound-rtp' && stat.kind === 'audio') {
      if (typeof stat.jitter === 'number') {
        jitterMs = Math.round(stat.jitter * 10000) / 10;
      }
      if (typeof stat.packetsLost === 'number') {
        packetsLost = stat.packetsLost;
      }
      if (rttMs === null && typeof stat.roundTripTime === 'number') {
        rttMs = Math.round(stat.roundTripTime * 10000) / 10;
      }
    }
  });

  if (codecId && codecs.has(codecId)) {
    codec = codecs.get(codecId) || null;
  }
  if (selectedLocalCandidateId && localCandidates.has(selectedLocalCandidateId)) {
    candidateType = localCandidates.get(selectedLocalCandidateId) || null;
  }

  return {
    telemetry: {
      connectionState: pc.connectionState,
      iceConnectionState: pc.iceConnectionState,
      rttMs,
      jitterMs,
      bitrateKbps,
      packetsLost,
      packetsReceivedOrSent: packetsCount,
      codec,
      candidateType,
      updatedAt: Date.now(),
    },
    nextState,
  };
}

/**
 * Clean transport adapter interface so SoundLink can scale from P2P mesh
 * to an SFU media server (e.g., LiveKit / mediasoup) without rewriting UI.
 */
export interface AudioTransportAdapter {
  readonly mode: 'p2p-mesh' | 'sfu';
  sendControl(receiverId: string, state: Partial<ReceiverControlState>): void;
  setAudioTrack(track: MediaStreamTrack | null): Promise<void>;
  disconnectPeer(receiverId: string): void;
  dispose(): void;
}

export function sendDataChannelMessage(
  channel: RTCDataChannel | null | undefined,
  msg: DataChannelMessage,
): boolean {
  if (!channel || channel.readyState !== 'open') return false;
  try {
    channel.send(JSON.stringify(msg));
    return true;
  } catch {
    return false;
  }
}

export function computeAdaptiveMultiplier(
  packetsLostDelta: number,
  rttMs: number | null,
  current: number,
): number {
  if (packetsLostDelta > 4 || (rttMs !== null && rttMs > 220)) {
    return Math.max(0.45, current - 0.15);
  }
  if (packetsLostDelta === 0 && (rttMs === null || rttMs < 90)) {
    return Math.min(1, current + 0.05);
  }
  return current;
}
