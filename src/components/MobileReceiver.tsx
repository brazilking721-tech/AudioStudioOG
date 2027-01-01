import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  Maximize2,
  Minimize2,
  PhoneOff,
  QrCode,
  Radio,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { QrScannerModal } from './QrScannerModal';
import { detectDeviceCapabilities, getShortDeviceName } from '../audio/capabilities';
import {
  sendDataChannelMessage,
  tuneOpusSdp,
} from '../audio/webrtcEngine';
import {
  QUALITY_PRESETS,
  type DataChannelMessage,
  type IceServerConfig,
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
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [localVolume, setLocalVolume] = useState(1);
  const [localMuted, setLocalMuted] = useState(false);
  const [masterVolume, setMasterVolume] = useState(1);
  const [masterMuted, setMasterMuted] = useState(false);
  const [syncOffsetMs, setSyncOffsetMs] = useState(0);
  const [qualityMode, setQualityMode] = useState<QualityMode>('balanced');

  const [audioUnlocked, setAudioUnlocked] = useState(false);
  const [hasRemoteAudio, setHasRemoteAudio] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [showScanner, setShowScanner] = useState(false);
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
  const remoteStreamRef = useRef<MediaStream | null>(null);
  const qualityModeRef = useRef<QualityMode>('balanced');
  const iceConfigRef = useRef<IceServerConfig>({
    iceServers: [{ urls: 'stun:stun.l.google.com:19302' }],
    hasTurn: false,
  });

  qualityModeRef.current = qualityMode;

  useEffect(() => {
    const effective =
      localMuted || masterMuted ? 0 : Math.max(0, Math.min(1.5, localVolume * masterVolume));
    if (gainNodeRef.current && audioCtxRef.current && audioCtxRef.current.state !== 'closed') {
      gainNodeRef.current.gain.setTargetAtTime(effective, audioCtxRef.current.currentTime, 0.025);
    }
  }, [localVolume, localMuted, masterVolume, masterMuted]);

  useEffect(() => {
    if (delayNodeRef.current && audioCtxRef.current && audioCtxRef.current.state !== 'closed') {
      const clampedSec = Math.max(0, Math.min(0.5, syncOffsetMs / 1000));
      delayNodeRef.current.delayTime.setTargetAtTime(clampedSec, audioCtxRef.current.currentTime, 0.03);
    }
  }, [syncOffsetMs]);

  useEffect(() => {
    fetch('/api/ice-config')
      .then((res) => res.json())
      .then((data: IceServerConfig) => {
        if (data?.iceServers?.length) iceConfigRef.current = data;
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    const onFsChange = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  const ensurePlaybackGraph = useCallback(
    async (stream: MediaStream | null) => {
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
      if (ctx.state === 'running') setAudioUnlocked(true);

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
          // ignore
        }

        if (audioElRef.current) {
          audioElRef.current.srcObject = stream;
          audioElRef.current.muted = true;
          audioElRef.current.play().catch(() => {});
        }
      }
    },
    [localMuted, localVolume, masterMuted, masterVolume, syncOffsetMs],
  );

  const unlockAudio = useCallback(async () => {
    await ensurePlaybackGraph(remoteStreamRef.current);
    setAudioUnlocked(true);
  }, [ensurePlaybackGraph]);

  const teardownPeer = useCallback(() => {
    dcRef.current?.close();
    dcRef.current = null;
    pcRef.current?.close();
    pcRef.current = null;
    try {
      streamSourceRef.current?.disconnect();
    } catch {
      // ignore
    }
    streamSourceRef.current = null;
    remoteStreamRef.current = null;
    setHasRemoteAudio(false);
  }, []);

  const applyJitterBufferTarget = useCallback((pc: RTCPeerConnection, mode: QualityMode) => {
    const targetMs = QUALITY_PRESETS[mode].jitterBufferTargetMs;
    pc.getReceivers().forEach((receiver) => {
      const r = receiver as RTCRtpReceiver & { jitterBufferTarget?: number | null };
      if ('jitterBufferTarget' in r) {
        try {
          r.jitterBufferTarget = targetMs;
        } catch {
          // ignore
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
          sendDataChannelMessage(channel, {
            type: 'receiver:name',
            deviceName: deviceName.trim() || getShortDeviceName(),
          });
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
            // ignore
          }
        };
      };

      return pc;
    },
    [applyJitterBufferTarget, deviceName, ensurePlaybackGraph, teardownPeer],
  );

  const connectWithCode = useCallback(async (overrideCode?: string, overrideToken?: string) => {
    const cleanCode = (overrideCode ?? codeInput).replace(/\D/g, '').slice(0, 6);
    const activeToken = overrideToken !== undefined ? overrideToken : tokenInput;
    if (cleanCode.length !== 6) {
      setErrorMsg('Enter the 6-digit code shown on your laptop.');
      return;
    }

    setErrorMsg(null);
    setPhase('connecting');

    if (audioCtxRef.current && audioCtxRef.current.state === 'suspended') {
      audioCtxRef.current.resume().catch(() => {});
    }

    try {
      const res = await fetch(`/api/pair/validate?code=${encodeURIComponent(cleanCode)}`);
      const data = await res.json();
      if (!res.ok || !data.valid) {
        setPhase('pair');
        setErrorMsg(data.reason || 'Code is invalid or expired.');
        return;
      }
      setHostName(data.hostName || 'Laptop');
    } catch {
      setPhase('pair');
      setErrorMsg('Could not reach the server.');
      return;
    }

    wsRef.current?.close();
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(`${proto}//${window.location.host}/ws`);
    wsRef.current = ws;

    ws.onopen = () => {
      ws.send(
        JSON.stringify({
          type: 'receiver:join',
          pairingCode: cleanCode,
          pairingToken: activeToken || undefined,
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
        case 'receiver:approved':
          setHostName(msg.hostName);
          setHostStreaming(msg.streaming);
          setPhase('connected');
          setupPeerConnection(ws);
          break;
        case 'receiver:declined':
          setPhase('declined');
          setErrorMsg(msg.reason);
          teardownPeer();
          ws.close();
          break;
        case 'receiver:kicked':
          setPhase('disconnected');
          setErrorMsg('Disconnected by the laptop.');
          teardownPeer();
          ws.close();
          break;
        case 'receiver:host-status':
          setHostStreaming(msg.streaming);
          break;
        case 'receiver:host-disconnected':
          setPhase('disconnected');
          setErrorMsg('The laptop closed its session.');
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
              // ignore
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
      setPhase((cur) => (cur === 'connected' || cur === 'waiting-approval' ? 'disconnected' : cur));
    };
  }, [applyJitterBufferTarget, caps.browserName, caps.osName, codeInput, deviceName, setupPeerConnection, teardownPeer, tokenInput]);

  const disconnect = useCallback(() => {
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type: 'receiver:leave' }));
      wsRef.current.close();
    }
    wsRef.current = null;
    teardownPeer();
    setPhase('pair');
    setErrorMsg(null);
  }, [teardownPeer]);

  useEffect(() => {
    return () => {
      wsRef.current?.close();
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
      // ignore
    }
  };

  const effectivePct = Math.round(
    (localMuted || masterMuted ? 0 : Math.min(1.5, localVolume * masterVolume)) * 100,
  );

  return (
    <div ref={containerRef} className="min-h-screen bg-[#09090B] text-zinc-100 flex flex-col">
      <audio ref={audioElRef} autoPlay playsInline className="hidden" />

      <header className="sticky top-0 z-30 h-14 px-4 sm:px-6 flex items-center justify-between border-b border-white/[0.08] bg-[#09090B]/85 backdrop-blur-md">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => {
              disconnect();
              onExitToHost();
            }}
            className="min-h-[40px] min-w-[40px] -ml-2 flex items-center justify-center rounded-lg text-zinc-400 hover:text-zinc-100"
            aria-label="Back"
          >
            <ArrowLeft className="w-4 h-4" />
          </button>
          <span className="font-display font-semibold text-base text-zinc-50">SoundLink</span>
        </div>

        <div className="flex items-center gap-1.5">
          {caps.hasFullscreen && phase === 'connected' && (
            <button
              type="button"
              onClick={toggleFullscreen}
              className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg text-zinc-300 hover:bg-white/[0.06]"
              aria-label={isFullscreen ? 'Exit fullscreen' : 'Fullscreen'}
            >
              {isFullscreen ? <Minimize2 className="w-4 h-4" /> : <Maximize2 className="w-4 h-4" />}
            </button>
          )}
          {phase === 'connected' && (
            <button
              type="button"
              onClick={disconnect}
              className="min-h-[38px] px-3 rounded-lg border border-white/12 text-xs font-medium text-zinc-200 hover:border-red-500/40 hover:text-red-200 inline-flex items-center gap-1.5"
            >
              <PhoneOff className="w-3.5 h-3.5" />
              Disconnect
            </button>
          )}
        </div>
      </header>

      <main className="flex-1 w-full max-w-md mx-auto px-4 py-8 flex flex-col justify-center">
        {(phase === 'pair' || phase === 'declined' || phase === 'disconnected') && (
          <div className="glass-panel rounded-2xl p-6 space-y-5">
            <div className="space-y-1 text-center">
              <h1 className="font-display text-2xl font-semibold text-zinc-50">
                Connect to Laptop
              </h1>
              <p className="text-sm text-zinc-400">
                Enter the 6-digit code shown on your laptop.
              </p>
            </div>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                void connectWithCode();
              }}
              className="space-y-4"
            >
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
                aria-label="6-digit pairing code"
                className="w-full h-14 rounded-xl bg-black/50 border border-white/12 px-4 text-center font-mono tabular-nums text-3xl tracking-[0.26em] text-zinc-50 placeholder:text-zinc-700 focus:border-lime-400/70 focus:outline-none"
              />

              <input
                type="text"
                maxLength={36}
                value={deviceName}
                onChange={(e) => setDeviceName(e.target.value)}
                placeholder="Phone name"
                aria-label="Phone name"
                className="w-full h-11 rounded-xl bg-black/40 border border-white/12 px-3.5 text-sm text-zinc-100 placeholder:text-zinc-600 focus:border-lime-400/70 focus:outline-none"
              />

              {errorMsg && (
                <div className="p-3 rounded-xl bg-red-500/10 border border-red-500/30 text-xs text-red-200 text-center">
                  {errorMsg}
                </div>
              )}

              <button
                type="submit"
                disabled={codeInput.length !== 6}
                className="w-full h-12 rounded-xl bg-lime-400 text-zinc-950 font-semibold text-sm hover:bg-lime-300 disabled:opacity-40 transition-colors"
              >
                Connect
              </button>
            </form>

            <div className="flex items-center gap-3 text-xs text-zinc-600">
              <div className="flex-1 h-px bg-white/[0.08]" />
              <span>or</span>
              <div className="flex-1 h-px bg-white/[0.08]" />
            </div>

            <button
              type="button"
              onClick={() => setShowScanner(true)}
              className="w-full h-12 rounded-xl border border-white/15 bg-white/[0.04] hover:bg-white/[0.08] text-zinc-100 font-medium text-sm inline-flex items-center justify-center gap-2 transition-colors"
            >
              <QrCode className="w-4 h-4 text-lime-400" />
              Scan QR Code
            </button>
          </div>
        )}

        {(phase === 'connecting' || phase === 'waiting-approval') && (
          <div className="glass-panel rounded-2xl p-8 text-center space-y-4">
            <div className="w-11 h-11 mx-auto rounded-full bg-lime-400/10 flex items-center justify-center">
              <Radio className="w-5 h-5 text-lime-400 animate-pulse" />
            </div>
            <div className="space-y-1">
              <h1 className="font-display text-xl font-semibold text-zinc-50">
                {phase === 'connecting' ? 'Connecting…' : 'Waiting for approval'}
              </h1>
              <p className="text-sm text-zinc-400">
                {phase === 'connecting'
                  ? 'Checking your pairing code.'
                  : `Tap “Allow” on ${hostName || 'your laptop'}.`}
              </p>
            </div>
            <button
              type="button"
              onClick={disconnect}
              className="min-h-[40px] px-4 py-2 rounded-lg border border-white/12 text-xs font-medium text-zinc-300"
            >
              Cancel
            </button>
          </div>
        )}

        {phase === 'connected' && (
          <div className="space-y-6">
            <div className="text-center space-y-1">
              <p className="text-xs text-lime-400 font-medium">
                Connected to {hostName || 'Laptop'}
              </p>
              <h1 className="font-display text-3xl font-semibold text-zinc-50">
                {hasRemoteAudio && hostStreaming ? 'Listening Live' : 'Ready to Play'}
              </h1>
            </div>

            <div className="glass-panel rounded-2xl p-5 space-y-4">
              <AudioVisualizer
                analyser={analyserNode}
                active={hasRemoteAudio && audioUnlocked && hostStreaming}
                height={136}
                barCount={36}
                idleLabel={
                  !audioUnlocked
                    ? 'Tap Enable Sound below'
                    : 'Waiting for laptop to start streaming'
                }
              />

              {!audioUnlocked && (
                <button
                  type="button"
                  onClick={unlockAudio}
                  className="w-full h-12 rounded-xl bg-lime-400 text-zinc-950 font-semibold text-sm hover:bg-lime-300"
                >
                  Enable Sound
                </button>
              )}
            </div>

            <div className="glass-panel rounded-2xl p-5 space-y-5">
              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <button
                    type="button"
                    onClick={() => {
                      void unlockAudio();
                      setLocalMuted((m) => !m);
                    }}
                    className="inline-flex items-center gap-2 text-sm font-medium text-zinc-100"
                  >
                    {localMuted || masterMuted ? (
                      <VolumeX className="w-4 h-4 text-zinc-500" />
                    ) : (
                      <Volume2 className="w-4 h-4 text-lime-400" />
                    )}
                    Volume
                  </button>
                  <span className="font-mono tabular-nums text-xs text-zinc-300">{effectivePct}%</span>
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
                  aria-label="Volume"
                  className="soundlink-slider"
                />
              </div>

              <div className="space-y-1.5 border-t border-white/[0.06] pt-4">
                <div className="flex items-center justify-between text-xs">
                  <span className="text-zinc-400">Timing adjustment</span>
                  <span className="font-mono tabular-nums text-zinc-400">{syncOffsetMs} ms</span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={500}
                  step={5}
                  value={syncOffsetMs}
                  onChange={(e) => setSyncOffsetMs(Number(e.target.value))}
                  aria-label="Timing adjustment"
                  className="soundlink-slider"
                />
              </div>
            </div>
          </div>
        )}
      </main>

      {showScanner && (
        <QrScannerModal
          onDecoded={({ code, token }) => {
            setShowScanner(false);
            setCodeInput(code);
            setTokenInput(token || '');
            void connectWithCode(code, token || '');
          }}
          onClose={() => setShowScanner(false)}
        />
      )}
    </div>
  );
}
