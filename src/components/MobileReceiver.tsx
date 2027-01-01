import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  Maximize2,
  Minimize2,
  PhoneOff,
  Radio,
  Smartphone,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { detectDeviceCapabilities, getShortDeviceName } from '../audio/capabilities';
import {
  readPeerStats,
  sendDataChannelMessage,
  tuneOpusSdp,
  type StatsSnapshotState,
} from '../audio/webrtcEngine';
import {
  QUALITY_PRESETS,
  type DataChannelMessage,
  type IceServerConfig,
  type PeerTelemetry,
  type QualityMode,
  type ServerToClientMessage,
} from '../types/protocol';
import { AudioVisualizer } from './AudioVisualizer';

interface MobileReceiverProps {
  initialCode?: string;
  initialToken?: string;
  onExitToHost: () => void;
}

type ReceiverPhase =
  | 'pair'
  | 'connecting'
  | 'waiting-approval'
  | 'connected'
  | 'declined'
  | 'disconnected';

const EMPTY_TELEMETRY: PeerTelemetry = {
  connectionState: 'new',
  iceConnectionState: 'new',
  rttMs: null,
  jitterMs: null,
  bitrateKbps: null,
  packetsLost: null,
  packetsReceivedOrSent: null,
  codec: null,
  candidateType: null,
  clockOffsetMs: null,
  dcOpen: false,
  updatedAt: 0,
};

export function MobileReceiver({
  initialCode = '',
  initialToken = '',
  onExitToHost,
}: MobileReceiverProps) {
  const [caps] = useState(() => detectDeviceCapabilities());
  const [phase, setPhase] = useState<ReceiverPhase>('pair');
  const [codeInput, setCodeInput] = useState(initialCode.replace(/\D/g, '').slice(0, 6));
  const [tokenInput, setTokenInput] = useState(initialToken);
  const [deviceName, setDeviceName] = useState(() => getShortDeviceName());
  const [hostName, setHostName] = useState('');
  const [hostStreaming, setHostStreaming] = useState(false);
  const [sourceLabel, setSourceLabel] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [statusNote, setStatusNote] = useState<string | null>(null);

  const [localVolume, setLocalVolume] = useState(1);
  const [localMuted, setLocalMuted] = useState(false);
  const [masterVolume, setMasterVolume] = useState(1);
  const [masterMuted, setMasterMuted] = useState(false);
  const [syncOffsetMs, setSyncOffsetMs] = useState(0);
  const [qualityMode, setQualityMode] = useState<QualityMode>('balanced');

  const [audioUnlocked, setAudioUnlocked] = useState(false);
  const [hasRemoteAudio, setHasRemoteAudio] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [telemetry, setTelemetry] = useState<PeerTelemetry>(EMPTY_TELEMETRY);
  const [analyserNode, setAnalyserNode] = useState<AnalyserNode | null>(null);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const audioElRef = useRef<HTMLAudioElement | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const pcRef = useRef<RTCPeerConnection | null>(null);
  const dcRef = useRef<RTCDataChannel | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const gainNodeRef = useRef<GainNode | null>(null);
  const delayNodeRef = useRef<DelayNode | null>(null);
  const streamSourceRef = useRef<MediaStreamAudioSourceNode | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const remoteStreamRef = useRef<MediaStream | null>(null);
  const statsStateRef = useRef<StatsSnapshotState>({ prevBytes: 0, prevTimestamp: 0 });
  const qualityModeRef = useRef<QualityMode>('balanced');
  const autoJoinedRef = useRef(false);
  const iceConfigRef = useRef<IceServerConfig>({
    iceServers: [{ urls: 'stun:stun.l.google.com:19302' }],
    hasTurn: false,
  });

  qualityModeRef.current = qualityMode;

  // Keep effective gain synced to Web Audio GainNode
  useEffect(() => {
    const effective = localMuted || masterMuted ? 0 : Math.max(0, Math.min(1.5, localVolume * masterVolume));
    if (gainNodeRef.current && audioCtxRef.current && audioCtxRef.current.state !== 'closed') {
      gainNodeRef.current.gain.setTargetAtTime(effective, audioCtxRef.current.currentTime, 0.025);
    } else if (audioElRef.current) {
      audioElRef.current.volume = Math.min(1, effective);
      audioElRef.current.muted = effective === 0;
    }
  }, [localVolume, localMuted, masterVolume, masterMuted]);

  // Keep sync delay node updated (0 - 500 ms)
  useEffect(() => {
    if (delayNodeRef.current && audioCtxRef.current && audioCtxRef.current.state !== 'closed') {
      const clampedSec = Math.max(0, Math.min(0.5, syncOffsetMs / 1000));
      delayNodeRef.current.delayTime.setTargetAtTime(clampedSec, audioCtxRef.current.currentTime, 0.03);
    }
  }, [syncOffsetMs]);

  // Load ICE configuration
  useEffect(() => {
    fetch('/api/ice-config')
      .then((res) => res.json())
      .then((data: IceServerConfig) => {
        if (data?.iceServers?.length) {
          iceConfigRef.current = data;
        }
      })
      .catch(() => {
        // Fallback STUN already set
      });
  }, []);

  useEffect(() => {
    const onFsChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  const ensurePlaybackGraph = useCallback(async (stream: MediaStream | null) => {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;

    if (!audioCtxRef.current || audioCtxRef.current.state === 'closed') {
      const ctx = new AudioCtx({ latencyHint: 'interactive' });
      const delay = ctx.createDelay(0.5);
      delay.delayTime.value = Math.max(0, Math.min(0.5, syncOffsetMs / 1000));
      const gain = ctx.createGain();
      const effective = localMuted || masterMuted ? 0 : Math.min(1.5, localVolume * masterVolume);
      gain.gain.value = effective;
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 512;
      analyser.smoothingTimeConstant = 0.78;

      delay.connect(gain);
      gain.connect(analyser);
      analyser.connect(ctx.destination);

      audioCtxRef.current = ctx;
      delayNodeRef.current = delay;
      gainNodeRef.current = gain;
      analyserRef.current = analyser;
      setAnalyserNode(analyser);
    }

    const ctx = audioCtxRef.current;
    if (ctx.state === 'suspended') {
      try {
        await ctx.resume();
      } catch {
        setAudioUnlocked(false);
      }
    }
    if (ctx.state === 'running') {
      setAudioUnlocked(true);
    }

    if (stream && delayNodeRef.current) {
      if (streamSourceRef.current) {
        try {
          streamSourceRef.current.disconnect();
        } catch {
          // ignore
        }
      }
      try {
        const src = ctx.createMediaStreamSource(stream);
        src.connect(delayNodeRef.current);
        streamSourceRef.current = src;
      } catch {
        // Fallback handled by <audio> element
      }

      // Attach stream muted to hidden <audio> to satisfy WebRTC Chromium audio pipeline bugs
      if (audioElRef.current) {
        audioElRef.current.srcObject = stream;
        audioElRef.current.muted = true;
        audioElRef.current.play().catch(() => {
          // Needs user gesture
        });
      }
    }
  }, [localMuted, localVolume, masterMuted, masterVolume, syncOffsetMs]);

  const unlockAudio = useCallback(async () => {
    await ensurePlaybackGraph(remoteStreamRef.current);
    setAudioUnlocked(true);
  }, [ensurePlaybackGraph]);

  const teardownPeer = useCallback(() => {
    if (dcRef.current) {
      try {
        dcRef.current.close();
      } catch {
        // ignore
      }
      dcRef.current = null;
    }
    if (pcRef.current) {
      try {
        pcRef.current.close();
      } catch {
        // ignore
      }
      pcRef.current = null;
    }
    if (streamSourceRef.current) {
      try {
        streamSourceRef.current.disconnect();
      } catch {
        // ignore
      }
      streamSourceRef.current = null;
    }
    remoteStreamRef.current = null;
    setHasRemoteAudio(false);
    statsStateRef.current = { prevBytes: 0, prevTimestamp: 0 };
    setTelemetry(EMPTY_TELEMETRY);
  }, []);

  const applyJitterBufferTarget = useCallback((pc: RTCPeerConnection, mode: QualityMode) => {
    const targetMs = QUALITY_PRESETS[mode].jitterBufferTargetMs;
    pc.getReceivers().forEach((receiver) => {
      const r = receiver as RTCRtpReceiver & { jitterBufferTarget?: number | null };
      if ('jitterBufferTarget' in r) {
        try {
          r.jitterBufferTarget = targetMs;
        } catch {
          // unsupported value
        }
      }
    });
  }, []);

  const setupPeerConnection = useCallback(
    (ws: WebSocket) => {
      teardownPeer();
      const pc = new RTCPeerConnection({ iceServers: iceConfigRef.current.iceServers });
      pcRef.current = pc;

      pc.onicecandidate = (event) => {
        if (event.candidate && ws.readyState === WebSocket.OPEN) {
          ws.send(
            JSON.stringify({
              type: 'signal:relay',
              targetId: 'host',
              payload: { kind: 'ice-candidate', candidate: event.candidate.toJSON() },
            }),
          );
        }
      };

      pc.onconnectionstatechange = () => {
        setTelemetry((prev) => ({
          ...prev,
          connectionState: pc.connectionState,
          iceConnectionState: pc.iceConnectionState,
        }));
        if (pc.connectionState === 'connected') {
          setStatusNote(null);
        } else if (pc.connectionState === 'disconnected') {
          setStatusNote('Network interrupted — waiting for automatic recovery…');
        }
      };

      pc.ontrack = (event) => {
        const stream = event.streams[0] || new MediaStream([event.track]);
        remoteStreamRef.current = stream;
        setHasRemoteAudio(true);
        applyJitterBufferTarget(pc, qualityModeRef.current);
        void ensurePlaybackGraph(stream);
      };

      pc.ondatachannel = (event) => {
        const channel = event.channel;
        dcRef.current = channel;

        channel.onopen = () => {
          setTelemetry((prev) => ({ ...prev, dcOpen: true }));
          sendDataChannelMessage(channel, {
            type: 'receiver:name',
            deviceName: deviceName.trim() || getShortDeviceName(),
          });
        };
        channel.onclose = () => {
          setTelemetry((prev) => ({ ...prev, dcOpen: false }));
        };
        channel.onmessage = (msgEv) => {
          try {
            const msg = JSON.parse(String(msgEv.data)) as DataChannelMessage;
            if (msg.type === 'dc:ping') {
              sendDataChannelMessage(channel, {
                type: 'dc:pong',
                sentAt: msg.sentAt,
                receivedAt: Date.now(),
              });
            } else if (msg.type === 'control:update') {
              const s = msg.state;
              if (typeof s.volume === 'number') setLocalVolume(s.volume);
              if (typeof s.muted === 'boolean') setLocalMuted(s.muted);
              if (typeof s.masterVolume === 'number') setMasterVolume(s.masterVolume);
              if (typeof s.masterMuted === 'boolean') setMasterMuted(s.masterMuted);
              if (typeof s.syncOffsetMs === 'number') setSyncOffsetMs(s.syncOffsetMs);
              if (typeof s.streaming === 'boolean') setHostStreaming(s.streaming);
              if (s.qualityMode && QUALITY_PRESETS[s.qualityMode]) {
                setQualityMode(s.qualityMode);
                if (pcRef.current) applyJitterBufferTarget(pcRef.current, s.qualityMode);
              }
            }
          } catch {
            // ignore malformed data channel messages
          }
        };
      };

      return pc;
    },
    [applyJitterBufferTarget, deviceName, ensurePlaybackGraph, teardownPeer],
  );

  // Poll real WebRTC inbound stats while connected
  useEffect(() => {
    if (phase !== 'connected') return;
    const timer = window.setInterval(async () => {
      const pc = pcRef.current;
      if (!pc || pc.connectionState === 'closed') return;
      try {
        const { telemetry: partial, nextState } = await readPeerStats(
          pc,
          'inbound',
          statsStateRef.current,
        );
        statsStateRef.current = nextState;
        setTelemetry((prev) => ({
          ...prev,
          ...partial,
          dcOpen: dcRef.current?.readyState === 'open',
        }));

        sendDataChannelMessage(dcRef.current, {
          type: 'receiver:telemetry',
          rttMs: partial.rttMs ?? null,
          jitterMs: partial.jitterMs ?? null,
          packetsLost: partial.packetsLost ?? null,
          bitrateKbps: partial.bitrateKbps ?? null,
          codec: partial.codec ?? null,
          candidateType: partial.candidateType ?? null,
          audioPlaying: Boolean(audioCtxRef.current?.state === 'running' && remoteStreamRef.current),
        });
      } catch {
        // ignore transient stats error
      }
    }, 1500);
    return () => window.clearInterval(timer);
  }, [phase]);

  const connectWithCode = useCallback(
    async (rawCode?: string, rawToken?: string) => {
      const cleanCode = (rawCode ?? codeInput).replace(/\D/g, '').slice(0, 6);
      if (cleanCode.length !== 6) {
        setErrorMsg('Enter the 6-digit pairing code shown on the laptop.');
        return;
      }

      setErrorMsg(null);
      setStatusNote(null);
      setPhase('connecting');

      // Unlock audio context immediately on explicit user tap when possible
      if (audioCtxRef.current && audioCtxRef.current.state === 'suspended') {
        audioCtxRef.current.resume().catch(() => {});
      }

      try {
        const validateRes = await fetch(`/api/pair/validate?code=${encodeURIComponent(cleanCode)}`);
        const validateData = await validateRes.json();
        if (!validateRes.ok || !validateData.valid) {
          setPhase('pair');
          setErrorMsg(validateData.reason || 'Pairing code is invalid or expired.');
          return;
        }
        setHostName(validateData.hostName || 'Laptop Transmitter');
      } catch {
        setPhase('pair');
        setErrorMsg('Could not reach signaling server.');
        return;
      }

      if (wsRef.current) {
        wsRef.current.close();
        wsRef.current = null;
      }

      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const ws = new WebSocket(`${proto}//${window.location.host}/ws`);
      wsRef.current = ws;

      ws.onopen = () => {
        ws.send(
          JSON.stringify({
            type: 'receiver:join',
            pairingCode: cleanCode,
            pairingToken: (rawToken ?? tokenInput) || undefined,
            deviceName: deviceName.trim() || getShortDeviceName(),
            userAgentSummary: `${caps.osName} · ${caps.browserName.replace('Google ', '').replace('Microsoft ', '')}`,
          }),
        );
      };

      ws.onmessage = async (event) => {
        let msg: ServerToClientMessage;
        try {
          msg = JSON.parse(String(event.data)) as ServerToClientMessage;
        } catch {
          return;
        }

        switch (msg.type) {
          case 'receiver:waiting':
            setHostName(msg.hostName);
            setPhase('waiting-approval');
            break;

          case 'receiver:approved': {
            setHostName(msg.hostName);
            setHostStreaming(msg.streaming);
            setSourceLabel(msg.sourceLabel);
            setPhase('connected');
            setupPeerConnection(ws);
            break;
          }

          case 'receiver:declined':
            setPhase('declined');
            setErrorMsg(msg.reason);
            teardownPeer();
            ws.close();
            break;

          case 'receiver:kicked':
            setPhase('disconnected');
            setErrorMsg(msg.reason);
            teardownPeer();
            ws.close();
            break;

          case 'receiver:host-status':
            setHostStreaming(msg.streaming);
            setSourceLabel(msg.sourceLabel);
            break;

          case 'receiver:host-disconnected':
            setPhase('disconnected');
            setErrorMsg('The laptop stopped its SoundLink session.');
            teardownPeer();
            ws.close();
            break;

          case 'signal:relay': {
            const pc = pcRef.current ?? setupPeerConnection(ws);
            if (msg.payload.kind === 'offer' && msg.payload.sdp) {
              await pc.setRemoteDescription(msg.payload.sdp);
              const rawAnswer = await pc.createAnswer();
              const tunedSdp = rawAnswer.sdp
                ? tuneOpusSdp(rawAnswer.sdp, qualityModeRef.current)
                : rawAnswer.sdp;
              await pc.setLocalDescription({ type: rawAnswer.type, sdp: tunedSdp });
              ws.send(
                JSON.stringify({
                  type: 'signal:relay',
                  targetId: 'host',
                  payload: { kind: 'answer', sdp: pc.localDescription },
                }),
              );
              applyJitterBufferTarget(pc, qualityModeRef.current);
            } else if (msg.payload.kind === 'ice-candidate' && msg.payload.candidate) {
              try {
                await pc.addIceCandidate(msg.payload.candidate);
              } catch {
                // Ignore stale candidates
              }
            }
            break;
          }

          case 'error':
            setErrorMsg(msg.message);
            break;
        }
      };

      ws.onclose = () => {
        setPhase((current) =>
          current === 'connected' || current === 'waiting-approval'
            ? 'disconnected'
            : current,
        );
      };
    },
    [
      applyJitterBufferTarget,
      caps.browserName,
      caps.osName,
      codeInput,
      deviceName,
      setupPeerConnection,
      teardownPeer,
      tokenInput,
    ],
  );

  // Auto-populate code from QR link, wait for user tap to approve/connect (security)
  useEffect(() => {
    if (initialCode && !autoJoinedRef.current) {
      autoJoinedRef.current = true;
      setCodeInput(initialCode.replace(/\D/g, '').slice(0, 6));
      setTokenInput(initialToken);
    }
  }, [initialCode, initialToken]);

  const disconnect = useCallback(() => {
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type: 'receiver:leave' }));
      wsRef.current.close();
    }
    wsRef.current = null;
    teardownPeer();
    setPhase('pair');
    setErrorMsg(null);
    setStatusNote(null);
  }, [teardownPeer]);

  useEffect(() => {
    return () => {
      if (wsRef.current) wsRef.current.close();
      teardownPeer();
      if (audioCtxRef.current && audioCtxRef.current.state !== 'closed') {
        void audioCtxRef.current.close();
      }
    };
  }, [teardownPeer]);

  const toggleFullscreen = async () => {
    try {
      if (!document.fullscreenElement && containerRef.current?.requestFullscreen) {
        await containerRef.current.requestFullscreen();
      } else if (document.fullscreenElement) {
        await document.exitFullscreen();
      }
    } catch {
      // Fallback safely ignored on iOS Safari
    }
  };

  const effectivePct = Math.round(
    (localMuted || masterMuted ? 0 : Math.min(1.5, localVolume * masterVolume)) * 100,
  );

  return (
    <div
      ref={containerRef}
      className="min-h-screen bg-[#09090B] text-zinc-100 flex flex-col justify-between"
    >
      {/* Hidden audio anchor for reliable mobile WebRTC playback */}
      <audio ref={audioElRef} autoPlay playsInline className="hidden" />

      {/* Compact single-row mobile top bar */}
      <header className="sticky top-0 z-30 h-14 px-4 sm:px-6 flex items-center justify-between gap-4 border-b border-white/[0.08] bg-[#09090B]/85 backdrop-blur-md">
        <div className="flex items-center gap-3 min-w-0">
          <button
            type="button"
            onClick={() => {
              disconnect();
              onExitToHost();
            }}
            className="min-h-[40px] min-w-[40px] -ml-2 flex items-center justify-center rounded-lg text-zinc-400 hover:text-zinc-100 hover:bg-white/[0.06] transition-colors shrink-0"
            aria-label="Back to transmitter dashboard"
          >
            <ArrowLeft className="w-4 h-4" />
          </button>
          <span className="font-display font-semibold text-base tracking-tight text-zinc-50 whitespace-nowrap shrink-0">
            SoundLink
          </span>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {caps.hasFullscreen && phase === 'connected' && (
            <button
              type="button"
              onClick={toggleFullscreen}
              className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg text-zinc-300 hover:bg-white/[0.06] transition-colors"
              aria-label={isFullscreen ? 'Exit fullscreen' : 'Enter fullscreen'}
            >
              {isFullscreen ? <Minimize2 className="w-4 h-4" /> : <Maximize2 className="w-4 h-4" />}
            </button>
          )}
          {phase === 'connected' && (
            <button
              type="button"
              onClick={disconnect}
              className="min-h-[40px] px-3 py-1.5 rounded-lg border border-white/12 text-xs font-medium text-zinc-200 hover:bg-red-500/15 hover:border-red-500/40 hover:text-red-200 transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <PhoneOff className="w-3.5 h-3.5" />
              Disconnect
            </button>
          )}
        </div>
      </header>

      <main className="flex-1 w-full max-w-xl mx-auto px-4 sm:px-6 py-8 flex flex-col justify-center">
        {(phase === 'pair' || phase === 'declined' || phase === 'disconnected') && (
          <div className="glass-panel rounded-2xl p-6 sm:p-8 space-y-6">
            <div className="space-y-1.5">
              <div className="flex items-center gap-2 text-lime-400">
                <Smartphone className="w-4 h-4" />
                <span className="text-xs font-medium">Receiver Mode</span>
              </div>
              <h1 className="font-display text-2xl sm:text-3xl font-semibold text-zinc-50 tracking-tight">
                {initialCode ? 'Approve Connection' : 'Pair with a Laptop'}
              </h1>
              <p className="text-sm text-zinc-400 leading-relaxed">
                {initialCode
                  ? 'Confirm your device name and request to receive live WebRTC audio from the laptop.'
                  : 'Enter the 6-digit pairing code shown on your computer’s SoundLink dashboard.'}
              </p>
            </div>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                void connectWithCode();
              }}
              className="space-y-5"
            >
              <label className="block space-y-1.5">
                <span className="text-xs font-medium text-zinc-300">6-digit pairing code</span>
                <input
                  type="text"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={6}
                  value={codeInput}
                  onChange={(e) => {
                    setCodeInput(e.target.value.replace(/\D/g, '').slice(0, 6));
                    if (tokenInput) setTokenInput('');
                  }}
                  placeholder="000000"
                  className="w-full h-14 rounded-xl bg-black/50 border border-white/12 px-4 text-center font-mono tabular-nums text-3xl tracking-[0.28em] text-zinc-50 placeholder:text-zinc-700 focus:border-lime-400/70 focus:outline-none"
                />
              </label>

              <label className="block space-y-1.5">
                <span className="text-xs font-medium text-zinc-300">Device name</span>
                <input
                  type="text"
                  maxLength={36}
                  value={deviceName}
                  onChange={(e) => setDeviceName(e.target.value)}
                  placeholder="Living Room Phone"
                  className="w-full h-11 rounded-xl bg-black/40 border border-white/12 px-3.5 text-sm text-zinc-100 placeholder:text-zinc-600 focus:border-lime-400/70 focus:outline-none"
                />
              </label>

              {errorMsg && (
                <div className="p-3.5 rounded-xl bg-red-500/10 border border-red-500/30 text-xs text-red-200 leading-relaxed">
                  {errorMsg}
                </div>
              )}

              <button
                type="submit"
                disabled={codeInput.length !== 6}
                className="w-full h-12 rounded-xl bg-lime-400 text-zinc-950 font-semibold text-sm hover:bg-lime-300 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
              >
                {initialCode ? 'Request Audio Connection' : 'Connect Receiver'}
              </button>
            </form>

            <p className="text-xs text-zinc-500 leading-relaxed text-center">
              Audio is encrypted end-to-end with WebRTC DTLS-SRTP and never recorded.
            </p>
          </div>
        )}

        {(phase === 'connecting' || phase === 'waiting-approval') && (
          <div className="glass-panel rounded-2xl p-8 text-center space-y-5">
            <div className="w-12 h-12 mx-auto rounded-full border border-lime-400/40 bg-lime-400/10 flex items-center justify-center">
              <Radio className="w-5 h-5 text-lime-400 animate-pulse" />
            </div>
            <div className="space-y-1.5">
              <h1 className="font-display text-2xl font-semibold text-zinc-50">
                {phase === 'connecting' ? 'Validating code…' : 'Waiting for laptop approval'}
              </h1>
              <p className="text-sm text-zinc-400">
                {phase === 'connecting'
                  ? 'Connecting to SoundLink signaling server.'
                  : `Click “Approve” next to “${deviceName}” on ${hostName || 'the laptop'} to start streaming.`}
              </p>
            </div>
            <button
              type="button"
              onClick={disconnect}
              className="min-h-[42px] px-5 py-2 rounded-lg border border-white/12 text-sm font-medium text-zinc-300 hover:bg-white/[0.06]"
            >
              Cancel
            </button>
          </div>
        )}

        {phase === 'connected' && (
          <div className="space-y-6">
            <div className="text-center space-y-1.5">
              <div className="flex items-center justify-center gap-2 text-xs text-zinc-400">
                <span className={telemetry.connectionState === 'connected' ? 'text-lime-400' : 'text-amber-300'}>
                  {telemetry.connectionState === 'connected' ? 'Connected' : `Link: ${telemetry.connectionState}`}
                </span>
                <span aria-hidden="true">·</span>
                <span>{hostName || 'Laptop'}</span>
                {sourceLabel && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="truncate max-w-[160px]">{sourceLabel}</span>
                  </>
                )}
              </div>
              <h1 className="font-display text-3xl font-semibold text-zinc-50 tracking-tight">
                {hasRemoteAudio && hostStreaming ? 'Receiving Live Audio' : hostStreaming ? 'Stream Starting…' : 'Ready for Audio'}
              </h1>
              <p className="text-xs text-zinc-500">
                {statusNote ||
                  (hasRemoteAudio && hostStreaming
                    ? `${QUALITY_PRESETS[qualityMode].label} mode · Playing through ${deviceName}`
                    : 'Press Start Streaming on the laptop to begin playback.')}
              </p>
            </div>

            {/* Real FFT visualizer */}
            <div className="glass-panel rounded-2xl p-6 space-y-5">
              <AudioVisualizer
                analyser={analyserNode}
                active={hasRemoteAudio && audioUnlocked && hostStreaming}
                height={148}
                barCount={40}
                idleLabel={
                  !audioUnlocked
                    ? 'Tap Enable audio below to unlock playback'
                    : hostStreaming
                      ? 'Waiting for audio track'
                      : 'Waiting for laptop to start streaming'
                }
              />

              {!audioUnlocked && (
                <button
                  type="button"
                  onClick={unlockAudio}
                  className="w-full h-12 rounded-xl bg-lime-400 text-zinc-950 font-semibold text-sm hover:bg-lime-300 transition-colors"
                >
                  Tap to Enable Audio
                </button>
              )}
            </div>

            {/* Individual Volume & Sync Controls */}
            <div className="glass-panel rounded-2xl p-6 space-y-5">
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <button
                    type="button"
                    onClick={() => {
                      void unlockAudio();
                      setLocalMuted((m) => !m);
                    }}
                    className="min-h-[40px] flex items-center gap-2 text-sm font-medium text-zinc-100"
                  >
                    {localMuted || masterMuted ? (
                      <VolumeX className="w-4 h-4 text-zinc-500" />
                    ) : (
                      <Volume2 className="w-4 h-4 text-lime-400" />
                    )}
                    <span>{localMuted ? 'Muted' : 'Device Volume'}</span>
                  </button>
                  <span className="font-mono tabular-nums text-sm text-zinc-300">
                    {effectivePct}%
                  </span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={1.5}
                  step={0.01}
                  value={localVolume}
                  onChange={(e) => {
                    void unlockAudio();
                    setLocalVolume(Number(e.target.value));
                  }}
                  aria-label="Individual device volume"
                  className="soundlink-slider"
                />
                {masterMuted && (
                  <p className="text-xs text-amber-300">Laptop master output is currently muted.</p>
                )}
              </div>

              <div className="space-y-2 border-t border-white/[0.08] pt-4">
                <div className="flex items-center justify-between text-xs">
                  <span className="text-zinc-300">Sync delay trim (align with other devices)</span>
                  <span className="font-mono tabular-nums text-zinc-400">{syncOffsetMs} ms</span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={500}
                  step={5}
                  value={syncOffsetMs}
                  onChange={(e) => setSyncOffsetMs(Number(e.target.value))}
                  aria-label="Sync delay offset in milliseconds"
                  className="soundlink-slider"
                />
              </div>
            </div>

            {/* Real Telemetry Readout (no fabricated metrics) */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 border-t border-white/[0.08] pt-5 text-center">
              <div>
                <p className="text-xs text-zinc-500">Latency (RTT)</p>
                <p className="font-mono tabular-nums text-base text-zinc-100 mt-0.5">
                  {telemetry.rttMs !== null ? `${telemetry.rttMs} ms` : '—'}
                </p>
              </div>
              <div>
                <p className="text-xs text-zinc-500">Bitrate</p>
                <p className="font-mono tabular-nums text-base text-zinc-100 mt-0.5">
                  {telemetry.bitrateKbps !== null ? `${telemetry.bitrateKbps} kbps` : '—'}
                </p>
              </div>
              <div>
                <p className="text-xs text-zinc-500">Jitter</p>
                <p className="font-mono tabular-nums text-base text-zinc-100 mt-0.5">
                  {telemetry.jitterMs !== null ? `${telemetry.jitterMs} ms` : '—'}
                </p>
              </div>
              <div>
                <p className="text-xs text-zinc-500">Codec</p>
                <p className="font-mono tabular-nums text-base text-zinc-100 mt-0.5">
                  {telemetry.codec ? telemetry.codec.replace('audio/', '').toUpperCase() : '—'}
                </p>
              </div>
            </div>
          </div>
        )}
      </main>

      <footer className="px-4 py-4 pb-safe text-center text-xs text-zinc-600">
        {caps.osName} · {caps.browserName} · {telemetry.candidateType ? `Path: ${telemetry.candidateType}` : 'WebRTC P2P'}
      </footer>
    </div>
  );
}
