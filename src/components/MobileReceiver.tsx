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
import type { Database } from 'firebase/database';
import { QrScannerModal } from './QrScannerModal';
import { detectDeviceCapabilities, getShortDeviceName } from '../audio/capabilities';
import {
  readPeerStats,
  sendDataChannelMessage,
  tuneOpusSdp,
  type StatsSnapshotState,
} from '../audio/webrtcEngine';
import { mapFirebaseError } from '../signaling/firebaseClient';
import {
  joinHostRoom,
  leaveHostRoom,
  sendReceiverSignalToHost,
  subscribeConnectionState,
  subscribeReceiverRoom,
} from '../signaling/firebaseSignaling';
import { getClientIceConfig } from '../signaling/iceConfig';
import {
  QUALITY_PRESETS,
  type DataChannelMessage,
  type IceServerConfig,
  type QualityMode,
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
  const [signalingConnected, setSignalingConnected] = useState(true);
  const [connectionAlert, setConnectionAlert] = useState<string | null>(null);
  const [waitingSlow, setWaitingSlow] = useState(false);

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
  const [showHelp, setShowHelp] = useState(false);
  const [rtcState, setRtcState] = useState<RTCPeerConnectionState | 'new'>('new');
  const [liveStats, setLiveStats] = useState<{
    rttMs: number | null;
    bitrateKbps: number | null;
    codec: string | null;
  }>({ rttMs: null, bitrateKbps: null, codec: null });
  const [analyserNode, setAnalyserNode] = useState<AnalyserNode | null>(null);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const audioElRef = useRef<HTMLAudioElement | null>(null);
  const pcRef = useRef<RTCPeerConnection | null>(null);
  const dcRef = useRef<RTCDataChannel | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const gainNodeRef = useRef<GainNode | null>(null);
  const delayNodeRef = useRef<DelayNode | null>(null);
  const streamSourceRef = useRef<MediaStreamAudioSourceNode | null>(null);
  const remoteStreamRef = useRef<MediaStream | null>(null);
  const qualityModeRef = useRef<QualityMode>('balanced');
  const dbRef = useRef<Database | null>(null);
  const roomCodeRef = useRef<string | null>(null);
  const receiverUidRef = useRef<string | null>(null);
  const unsubRoomRef = useRef<(() => void) | null>(null);
  const unsubConnRef = useRef<(() => void) | null>(null);
  const hasConnectedOnceRef = useRef(false);
  const wasApprovedRef = useRef(false);
  const pendingCandidatesRef = useRef<RTCIceCandidateInit[]>([]);
  const statsStateRef = useRef<StatsSnapshotState>({ prevBytes: 0, prevTimestamp: 0 });
  const iceConfigRef = useRef<IceServerConfig>(getClientIceConfig());

  qualityModeRef.current = qualityMode;

  useEffect(() => {
    const effective =
      localMuted || masterMuted ? 0 : Math.max(0, Math.min(1.5, localVolume * masterVolume));
    if (gainNodeRef.current && audioCtxRef.current && audioCtxRef.current.state !== 'closed') {
      gainNodeRef.current.gain.setTargetAtTime(effective, audioCtxRef.current.currentTime, 0.025);
    }
    if (audioElRef.current && !audioElRef.current.muted) {
      audioElRef.current.volume = Math.max(0, Math.min(1, effective));
    }
  }, [localVolume, localMuted, masterVolume, masterMuted]);

  useEffect(() => {
    if (delayNodeRef.current && audioCtxRef.current && audioCtxRef.current.state !== 'closed') {
      const clampedSec = Math.max(0, Math.min(0.5, syncOffsetMs / 1000));
      delayNodeRef.current.delayTime.setTargetAtTime(clampedSec, audioCtxRef.current.currentTime, 0.03);
    }
  }, [syncOffsetMs]);

  useEffect(() => {
    if (phase !== 'waiting-approval') {
      setWaitingSlow(false);
      return;
    }
    const timer = window.setTimeout(() => setWaitingSlow(true), 8000);
    return () => window.clearTimeout(timer);
  }, [phase]);

  useEffect(() => {
    const onFsChange = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  const stopListeners = useCallback(() => {
    if (unsubRoomRef.current) {
      unsubRoomRef.current();
      unsubRoomRef.current = null;
    }
    if (unsubConnRef.current) {
      unsubConnRef.current();
      unsubConnRef.current = null;
    }
    hasConnectedOnceRef.current = false;
    wasApprovedRef.current = false;
    setSignalingConnected(true);
    setConnectionAlert(null);
  }, []);

  const sendReceiverSignal = useCallback(
    async (payload: {
      kind: 'offer' | 'answer' | 'ice-candidate';
      sdp?: RTCSessionDescriptionInit | null;
      candidate?: RTCIceCandidateInit;
    }) => {
      const db = dbRef.current;
      const code = roomCodeRef.current;
      const uid = receiverUidRef.current;
      if (!db || !code || !uid) return;
      try {
        await sendReceiverSignalToHost(db, code, uid, payload);
      } catch {
        // ignore transient blip — RTDB auto-reconnects
      }
    },
    [],
  );

  const ensurePlaybackGraph = useCallback(
    async (stream: MediaStream | null) => {
      // Help iOS 17+ route sound to Bluetooth speakers/earbuds even when silent switch is on
      const navWithSession = navigator as Navigator & { audioSession?: { type: string } };
      if (navWithSession.audioSession) {
        try {
          navWithSession.audioSession.type = 'playback';
        } catch {
          // ignore
        }
      }

      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;

      if (AudioCtx && (!audioCtxRef.current || audioCtxRef.current.state === 'closed')) {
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

        ctx.onstatechange = () => {
          setAudioUnlocked(ctx.state === 'running');
        };

        audioCtxRef.current = ctx;
        delayNodeRef.current = delay;
        gainNodeRef.current = gain;
        setAnalyserNode(analyser);
      }

      const ctx = audioCtxRef.current;
      let ctxRunning = Boolean(ctx && ctx.state === 'running');
      if (ctx && ctx.state === 'suspended') {
        try {
          await ctx.resume();
        } catch {
          // Autoplay blocked — user must tap Enable Sound
        }
        ctxRunning = (ctx.state as AudioContextState) === 'running';
      }

      if (stream) {
        let routedViaWebAudio = false;
        if (ctx && delayNodeRef.current && ctxRunning) {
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
            routedViaWebAudio = true;
          } catch {
            routedViaWebAudio = false;
          }
        }

        if (audioElRef.current) {
          audioElRef.current.srcObject = stream;
          // Mute <audio> when WebAudio handles gain/delay/analyser; unmute as direct fallback
          audioElRef.current.muted = routedViaWebAudio;
          if (!routedViaWebAudio) {
            const effective = localMuted || masterMuted ? 0 : Math.min(1, localVolume * masterVolume);
            audioElRef.current.volume = effective;
          }
          try {
            await audioElRef.current.play();
            setAudioUnlocked(routedViaWebAudio ? ctxRunning : true);
          } catch {
            setAudioUnlocked(routedViaWebAudio && ctxRunning);
          }
        } else {
          setAudioUnlocked(ctxRunning);
        }
      } else {
        setAudioUnlocked(ctxRunning);
      }
    },
    [localMuted, localVolume, masterMuted, masterVolume, syncOffsetMs],
  );

  const unlockAudio = useCallback(async () => {
    await ensurePlaybackGraph(remoteStreamRef.current);
  }, [ensurePlaybackGraph]);

  const teardownPeer = useCallback(() => {
    dcRef.current?.close();
    dcRef.current = null;
    pcRef.current?.close();
    pcRef.current = null;
    pendingCandidatesRef.current = [];
    statsStateRef.current = { prevBytes: 0, prevTimestamp: 0 };
    try {
      streamSourceRef.current?.disconnect();
    } catch {
      // ignore
    }
    streamSourceRef.current = null;
    remoteStreamRef.current = null;
    if (audioElRef.current) {
      audioElRef.current.pause();
      audioElRef.current.srcObject = null;
    }
    setHasRemoteAudio(false);
    setRtcState('new');
    setLiveStats({ rttMs: null, bitrateKbps: null, codec: null });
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

  const setupPeerConnection = useCallback(() => {
    teardownPeer();
    const pc = new RTCPeerConnection({ iceServers: iceConfigRef.current.iceServers });
    pcRef.current = pc;

    pc.onconnectionstatechange = () => {
      setRtcState(pc.connectionState);
    };

    pc.onicecandidate = (event) => {
      if (event.candidate) {
        void sendReceiverSignal({
          kind: 'ice-candidate',
          candidate: event.candidate.toJSON(),
        });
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
  }, [applyJitterBufferTarget, deviceName, ensurePlaybackGraph, sendReceiverSignal, teardownPeer]);

  const connectWithCode = useCallback(
    async (overrideCode?: string, overrideToken?: string) => {
      const cleanCode = (overrideCode ?? codeInput).replace(/\D/g, '').slice(0, 6);
      const activeToken = overrideToken !== undefined ? overrideToken : tokenInput;
      if (cleanCode.length !== 6) {
        setErrorMsg('Wrong code — enter all 6 digits shown on your laptop.');
        return;
      }

      // Clean up any prior room before joining again
      stopListeners();
      const prevDb = dbRef.current;
      const prevCode = roomCodeRef.current;
      const prevUid = receiverUidRef.current;
      roomCodeRef.current = null;
      receiverUidRef.current = null;
      if (prevDb && prevCode && prevUid) {
        void leaveHostRoom(prevDb, prevCode, prevUid);
      }
      teardownPeer();

      setErrorMsg(null);
      setConnectionAlert(null);
      setPhase('connecting');
      iceConfigRef.current = getClientIceConfig();

      if (audioCtxRef.current && audioCtxRef.current.state === 'suspended') {
        audioCtxRef.current.resume().catch(() => {});
      }

      try {
        const joined = await joinHostRoom({
          pairingCode: cleanCode,
          pairingToken: activeToken || undefined,
          deviceName: deviceName.trim() || getShortDeviceName(),
          userAgentSummary: `${caps.osName} · ${caps.browserName.replace('Google ', '').replace('Microsoft ', '')}`,
        });

        dbRef.current = joined.db;
        roomCodeRef.current = joined.code;
        receiverUidRef.current = joined.receiverUid;
        hasConnectedOnceRef.current = false;
        wasApprovedRef.current = false;
        setHostName(joined.hostName);
        setHostStreaming(joined.streaming);
        setPhase('waiting-approval');

        unsubConnRef.current = subscribeConnectionState(joined.db, (connected) => {
          setSignalingConnected(connected);
          if (connected) {
            hasConnectedOnceRef.current = true;
            setConnectionAlert(null);
          } else if (hasConnectedOnceRef.current) {
            setConnectionAlert('Connection lost — auto-reconnecting to Firebase…');
          }
        });

        unsubRoomRef.current = subscribeReceiverRoom(joined.db, joined.code, joined.receiverUid, {
          onRoomMeta: (meta) => {
            if (!meta.exists) {
              stopListeners();
              roomCodeRef.current = null;
              receiverUidRef.current = null;
              teardownPeer();
              setPhase('disconnected');
              setErrorMsg('Connection lost — the laptop closed its session. Tap Retry once it is back.');
              return;
            }
            setHostName(meta.hostName);
            setHostStreaming(meta.streaming);
          },
          onStatusChange: (status) => {
            if (status === 'approved') {
              if (!wasApprovedRef.current) {
                wasApprovedRef.current = true;
                setPhase('connected');
                setConnectionAlert(null);
                setupPeerConnection();
              }
            } else if (status === 'declined') {
              stopListeners();
              roomCodeRef.current = null;
              receiverUidRef.current = null;
              teardownPeer();
              setPhase('declined');
              setErrorMsg('Permission denied — the laptop declined this connection. Tap Retry to ask again.');
            } else if (status === 'kicked') {
              stopListeners();
              roomCodeRef.current = null;
              receiverUidRef.current = null;
              teardownPeer();
              setPhase('disconnected');
              setErrorMsg('Disconnected by the laptop. Enter the code or tap Retry to reconnect.');
            } else if (status === 'removed') {
              stopListeners();
              roomCodeRef.current = null;
              receiverUidRef.current = null;
              teardownPeer();
              setPhase('disconnected');
              setErrorMsg('Connection lost — session expired or reset. Tap Retry to reconnect.');
            }
          },
          onOffer: async (sdp) => {
            const pc = pcRef.current ?? setupPeerConnection();
            try {
              await pc.setRemoteDescription(sdp);
              const queued = pendingCandidatesRef.current.splice(
                0,
                pendingCandidatesRef.current.length,
              );
              for (const cand of queued) {
                try {
                  await pc.addIceCandidate(cand);
                } catch {
                  // ignore stale candidate
                }
              }
              const rawAnswer = await pc.createAnswer();
              const tunedSdp = rawAnswer.sdp
                ? tuneOpusSdp(rawAnswer.sdp, qualityModeRef.current)
                : rawAnswer.sdp;
              await pc.setLocalDescription({ type: rawAnswer.type, sdp: tunedSdp });
              await sendReceiverSignal({ kind: 'answer', sdp: pc.localDescription });
              applyJitterBufferTarget(pc, qualityModeRef.current);
            } catch {
              setConnectionAlert('Audio handshake interrupted — tap Retry if sound does not start.');
            }
          },
          onIceCandidate: async (candidate) => {
            const pc = pcRef.current ?? setupPeerConnection();
            if (pc.remoteDescription) {
              try {
                await pc.addIceCandidate(candidate);
              } catch {
                // ignore stale candidate
              }
            } else {
              pendingCandidatesRef.current.push(candidate);
            }
          },
          onError: (sigErr) => {
            if (sigErr.code === 'permission-denied' || sigErr.code === 'auth-disabled') {
              stopListeners();
              roomCodeRef.current = null;
              receiverUidRef.current = null;
              teardownPeer();
              setPhase('pair');
              setErrorMsg(sigErr.message);
            } else {
              setConnectionAlert(sigErr.message);
            }
          },
        });
      } catch (err) {
        const mapped = mapFirebaseError(err, 'connection-lost');
        if (mapped.code === 'wrong-code' || mapped.code === 'code-expired') {
          setTokenInput('');
        }
        setPhase('pair');
        setErrorMsg(mapped.message);
      }
    },
    [
      applyJitterBufferTarget,
      caps.browserName,
      caps.osName,
      codeInput,
      deviceName,
      sendReceiverSignal,
      setupPeerConnection,
      stopListeners,
      teardownPeer,
      tokenInput,
    ],
  );

  const disconnect = useCallback(() => {
    stopListeners();
    const db = dbRef.current;
    const code = roomCodeRef.current;
    const uid = receiverUidRef.current;
    roomCodeRef.current = null;
    receiverUidRef.current = null;
    if (db && code && uid) {
      void leaveHostRoom(db, code, uid);
    }
    teardownPeer();
    setPhase('pair');
    setErrorMsg(null);
  }, [stopListeners, teardownPeer]);

  useEffect(() => {
    if (phase !== 'connected') return;
    const timer = window.setInterval(async () => {
      const pc = pcRef.current;
      if (!pc || pc.connectionState !== 'connected') return;
      try {
        const { telemetry, nextState } = await readPeerStats(
          pc,
          'inbound',
          statsStateRef.current,
        );
        statsStateRef.current = nextState;
        const rttMs = telemetry.rttMs ?? null;
        const bitrateKbps = telemetry.bitrateKbps ?? null;
        const codec = telemetry.codec ?? null;
        setLiveStats({ rttMs, bitrateKbps, codec });
        sendDataChannelMessage(dcRef.current, {
          type: 'receiver:telemetry',
          rttMs,
          jitterMs: telemetry.jitterMs ?? null,
          packetsLost: telemetry.packetsLost ?? null,
          bitrateKbps,
          codec,
          candidateType: telemetry.candidateType ?? null,
          audioPlaying: Boolean(hasRemoteAudio && audioUnlocked && hostStreaming),
        });
      } catch {
        // ignore
      }
    }, 2000);
    return () => window.clearInterval(timer);
  }, [audioUnlocked, hasRemoteAudio, hostStreaming, phase]);

  useEffect(() => {
    return () => {
      stopListeners();
      const db = dbRef.current;
      const code = roomCodeRef.current;
      const uid = receiverUidRef.current;
      roomCodeRef.current = null;
      receiverUidRef.current = null;
      if (db && code && uid) {
        void leaveHostRoom(db, code, uid);
      }
      teardownPeer();
      if (audioCtxRef.current && audioCtxRef.current.state !== 'closed') {
        void audioCtxRef.current.close();
      }
    };
  }, [stopListeners, teardownPeer]);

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
    <div ref={containerRef} className="min-h-screen nb-backdrop text-[#111111] flex flex-col">
      <audio ref={audioElRef} autoPlay playsInline className="hidden" />

      <header className="sticky top-0 z-30 h-16 px-4 sm:px-6 flex items-center justify-between border-b-[2.5px] border-[#111111] bg-[#FAF9F5]">
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => {
              disconnect();
              onExitToHost();
            }}
            className="nb-btn w-10 h-10 bg-white text-[#111111] flex items-center justify-center"
            aria-label="Back"
          >
            <ArrowLeft className="w-4 h-4" strokeWidth={2.5} />
          </button>
          <span className="font-display font-extrabold text-lg tracking-tight text-[#111111]">
            SoundLink
          </span>
        </div>

        <div className="flex items-center gap-2">
          {caps.hasFullscreen && phase === 'connected' && (
            <button
              type="button"
              onClick={toggleFullscreen}
              className="nb-btn w-10 h-10 bg-white text-[#111111] flex items-center justify-center"
              aria-label={isFullscreen ? 'Exit fullscreen' : 'Fullscreen'}
            >
              {isFullscreen ? <Minimize2 className="w-4 h-4" /> : <Maximize2 className="w-4 h-4" />}
            </button>
          )}
          {phase === 'connected' ? (
            <button
              type="button"
              onClick={disconnect}
              className="nb-btn min-h-[40px] px-3 bg-[#FF4F87] text-[#111111] text-xs font-bold inline-flex items-center gap-1.5"
            >
              <PhoneOff className="w-3.5 h-3.5" />
              Disconnect
            </button>
          ) : (
            <button
              type="button"
              onClick={() => setShowScanner(true)}
              className="nb-btn w-10 h-10 bg-[#8C6BFF] text-[#111111] flex items-center justify-center"
              aria-label="Scan QR Code"
            >
              <QrCode className="w-4 h-4" strokeWidth={2.5} />
            </button>
          )}
        </div>
      </header>

      <main className="flex-1 w-full max-w-md mx-auto px-5 py-8 flex flex-col justify-center">
        {(phase === 'pair' || phase === 'declined' || phase === 'disconnected') && (
          <div className="space-y-6">
            {/* Reference-style bold two-line display headline */}
            <div className="space-y-2">
              <h1 className="font-display font-extrabold text-[42px] leading-[0.98] tracking-[-0.03em] text-[#111111]">
                Listen live.
                <br />
                Everywhere.
              </h1>
              <p className="text-sm font-medium text-[#111111]/65">
                Type the 6-digit code from your laptop or scan the QR.
              </p>
            </div>

            {/* Signature reference input row: # code box + yellow square button */}
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void connectWithCode();
              }}
              className="space-y-3.5"
            >
              <div className="flex items-stretch gap-2.5">
                <div className="flex-1 h-14 rounded-2xl bg-white border-[2.5px] border-[#111111] shadow-[3px_3px_0_#111111] px-4 flex items-center gap-2.5">
                  <span className="font-display font-extrabold text-xl text-[#111111] select-none">
                    #
                  </span>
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
                    className="w-full bg-transparent font-mono tabular-nums font-bold text-2xl tracking-[0.2em] text-[#111111] placeholder:text-[#111111]/25 focus:outline-none"
                  />
                </div>
                <button
                  type="submit"
                  disabled={codeInput.length !== 6}
                  aria-label="Connect"
                  className="nb-btn h-14 px-5 bg-[#FFD426] text-[#111111] font-display font-extrabold text-sm shrink-0"
                >
                  Go
                </button>
              </div>

              <input
                type="text"
                maxLength={36}
                value={deviceName}
                onChange={(e) => setDeviceName(e.target.value)}
                placeholder="Phone name"
                aria-label="Phone name"
                className="w-full h-11 rounded-xl bg-white border-2 border-[#111111] shadow-[2px_2px_0_#111111] px-3.5 text-sm font-bold text-[#111111] placeholder:text-[#111111]/35 focus:outline-none"
              />

              {initialCode && codeInput.length === 6 && !errorMsg && (
                <p className="text-xs font-bold text-[#178A35] text-center">
                  Code ready — tap Go to connect
                </p>
              )}

              {errorMsg && (
                <div className="p-3 rounded-xl bg-[#FF4F87]/25 border-2 border-[#111111] text-xs font-bold text-[#111111] text-center space-y-2">
                  <p>{errorMsg}</p>
                  {codeInput.length === 6 && (
                    <button
                      type="button"
                      onClick={() => void connectWithCode()}
                      className="nb-btn min-h-[36px] px-4 py-1 bg-[#FFD426] text-[#111111] text-xs font-bold"
                    >
                      Retry
                    </button>
                  )}
                </div>
              )}
            </form>

            {/* Quick action folder cards */}
            <div className="pt-1 space-y-3">
              <p className="font-display text-sm font-extrabold text-[#111111]">Quick connect</p>
              <button
                type="button"
                onClick={() => setShowScanner(true)}
                className="w-full text-left"
              >
                <span className="nb-folder-tab bg-[#8C6BFF]" aria-hidden="true" />
                <div className="nb-card p-4 flex items-center gap-3.5 hover:-translate-x-0.5 hover:-translate-y-0.5 transition-transform">
                  <span className="nb-icon-tile w-12 h-12 bg-[#8C6BFF]">
                    <QrCode className="w-6 h-6" strokeWidth={2.25} />
                  </span>
                  <div className="min-w-0">
                    <p className="font-display text-base font-extrabold text-[#111111]">
                      Scan QR Code
                    </p>
                    <p className="text-xs font-medium text-[#111111]/60">
                      Open camera or pick a screenshot
                    </p>
                  </div>
                </div>
              </button>

              <button
                type="button"
                onClick={() => setShowHelp((v) => !v)}
                className="nb-btn w-full min-h-[44px] px-4 py-2.5 bg-[#FFE48C] text-[#111111] text-xs font-bold text-left flex items-center justify-between gap-2"
              >
                <span>Bluetooth or USB cable not working? Tap for alerts &amp; fix</span>
                <span className="font-mono text-sm shrink-0">{showHelp ? '−' : '+'}</span>
              </button>

              {showHelp && (
                <div className="nb-card bg-white p-4 space-y-3 text-xs text-[#111111]">
                  <div className="p-3 rounded-xl bg-[#FF4F87]/15 border-2 border-[#111111] space-y-1">
                    <p className="font-display font-extrabold">Bluetooth warning</p>
                    <p className="font-medium leading-relaxed">
                      Browsers cannot stream audio through the Web Bluetooth API (ignore API key or
                      Bluetooth permission prompts). Pair your speaker in your phone&apos;s normal{' '}
                      <span className="font-bold">Settings → Bluetooth</span>, then enter the
                      6-digit code above.
                    </p>
                  </div>

                  <div className="p-3 rounded-xl bg-[#FFE48C]/60 border-2 border-[#111111] space-y-1">
                    <p className="font-display font-extrabold">Two phones connected by USB cable</p>
                    <p className="font-medium leading-relaxed">
                      A phone-to-phone cable only charges or transfers files — it cannot send live
                      audio. Connect both devices to the same Wi-Fi or Hotspot and use the 6-digit
                      code.
                    </p>
                  </div>

                  <div className="p-3 rounded-xl bg-[#B6E623]/30 border-2 border-[#111111] space-y-1">
                    <p className="font-display font-extrabold">Android / PC USB mode alert</p>
                    <p className="font-medium leading-relaxed">
                      Turn <span className="font-bold">USB Tethering ON</span> (not Charging only)
                      for a faster wired network link. Enable{' '}
                      <span className="font-bold">USB Debugging</span> in Developer Options only if
                      you use a native desktop helper tool (such as scrcpy or sndcpy).
                    </p>
                  </div>
                </div>
              )}
            </div>
          </div>
        )}

        {(phase === 'connecting' || phase === 'waiting-approval') && (
          <div>
            <span className="nb-folder-tab bg-[#FFD426]" aria-hidden="true" />
            <div className="nb-card p-8 text-center space-y-4">
              <div className="nb-icon-tile w-14 h-14 mx-auto bg-[#FFD426]">
                <Radio className="w-7 h-7 animate-pulse" strokeWidth={2.25} />
              </div>
              <div className="space-y-1">
                <h1 className="font-display text-2xl font-extrabold text-[#111111]">
                  {phase === 'connecting' ? 'Connecting…' : 'Waiting for approval'}
                </h1>
                <p className="text-sm font-medium text-[#111111]/65">
                  {phase === 'connecting'
                    ? 'Checking your pairing code.'
                    : `Tap “Allow” on ${hostName || 'your laptop'}.`}
                </p>
              </div>
              {(!signalingConnected || connectionAlert || (phase === 'waiting-approval' && waitingSlow)) && (
                <div className="p-3 rounded-xl bg-[#FFE48C] border-2 border-[#111111] text-xs font-bold text-[#111111] space-y-2">
                  <p>
                    {connectionAlert ||
                      (!signalingConnected
                        ? 'Connection lost — auto-reconnecting…'
                        : `Still waiting for ${hostName || 'the host'}. Keep the host screen open and awake (do not close or switch away from it), then tap Retry if needed.`)}
                  </p>
                  <button
                    type="button"
                    onClick={() => void connectWithCode()}
                    className="nb-btn min-h-[36px] px-4 py-1 bg-white text-[#111111] text-xs font-bold"
                  >
                    Retry
                  </button>
                </div>
              )}
              <button
                type="button"
                onClick={disconnect}
                className="nb-btn min-h-[42px] px-5 py-2 bg-white text-[#111111] text-xs font-bold"
              >
                Cancel
              </button>
            </div>
          </div>
        )}

        {phase === 'connected' && (
          <div className="space-y-6">
            <div className="space-y-1">
              <p
                className={`text-xs font-bold ${
                  rtcState === 'failed' || rtcState === 'disconnected'
                    ? 'text-[#C2185B]'
                    : rtcState === 'connected'
                      ? 'text-[#178A35]'
                      : 'text-[#111111]/65'
                }`}
              >
                {rtcState === 'failed'
                  ? `Audio link failed — connect both devices to same Wi-Fi`
                  : rtcState === 'disconnected'
                    ? `Audio link interrupted — reconnecting…`
                    : rtcState === 'connected'
                      ? `Connected to ${hostName || 'Laptop'}${liveStats.rttMs !== null ? ` · ${liveStats.rttMs} ms` : ''}${liveStats.bitrateKbps !== null ? ` · ${liveStats.bitrateKbps} kbps` : ''}`
                      : `Connecting audio to ${hostName || 'Laptop'}…`}
              </p>
              <h1 className="font-display font-extrabold text-4xl leading-tight tracking-[-0.03em] text-[#111111]">
                {rtcState === 'failed'
                  ? 'Audio Blocked'
                  : rtcState !== 'connected'
                    ? 'Linking Audio…'
                    : hasRemoteAudio && hostStreaming
                      ? 'Listening Live'
                      : 'Ready to Play'}
              </h1>
            </div>

            {(!signalingConnected || connectionAlert) && (
              <div className="p-3.5 rounded-xl bg-[#FF4F87]/20 border-2 border-[#111111] text-xs font-bold text-[#111111] flex items-center justify-between gap-3">
                <span>{connectionAlert || 'Connection lost — auto-reconnecting…'}</span>
                <button
                  type="button"
                  onClick={() => void connectWithCode()}
                  className="nb-btn min-h-[36px] px-3.5 py-1 bg-[#FFD426] text-[#111111] text-xs font-bold shrink-0"
                >
                  Retry
                </button>
              </div>
            )}

            {rtcState === 'failed' && (
              <div className="p-3.5 rounded-xl bg-[#FFE48C] border-2 border-[#111111] text-xs font-bold text-[#111111] space-y-2.5">
                <p>
                  Your phone and laptop could not reach each other directly. Keep both on the same
                  Wi-Fi/Hotspot (or add TURN server details in Netlify for different networks), then
                  tap Retry.
                </p>
                <button
                  type="button"
                  onClick={() => void connectWithCode()}
                  className="nb-btn min-h-[38px] px-4 py-1.5 bg-[#FFD426] text-[#111111] text-xs font-bold"
                >
                  Retry Connection
                </button>
              </div>
            )}

            <div>
              <span className="nb-folder-tab bg-[#26D052]" aria-hidden="true" />
              <div className="nb-card p-5 space-y-4">
                <AudioVisualizer
                  analyser={analyserNode}
                  active={rtcState === 'connected' && hasRemoteAudio && audioUnlocked && hostStreaming}
                  height={136}
                  barCount={36}
                  idleLabel={
                    rtcState === 'failed'
                      ? 'Audio connection failed'
                      : rtcState !== 'connected'
                        ? 'Connecting audio link…'
                        : !audioUnlocked
                          ? 'Tap Enable Sound below'
                          : 'Waiting for laptop to start streaming'
                  }
                />

                {!audioUnlocked && rtcState !== 'failed' && (
                  <button
                    type="button"
                    onClick={unlockAudio}
                    className="nb-btn w-full h-12 bg-[#FFD426] text-[#111111] font-display font-extrabold text-sm"
                  >
                    Enable Sound
                  </button>
                )}
              </div>
            </div>

            <div>
              <span className="nb-folder-tab bg-[#B6E623]" aria-hidden="true" />
              <div className="nb-card p-5 space-y-5">
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <button
                      type="button"
                      onClick={() => {
                        void unlockAudio();
                        setLocalMuted((m) => !m);
                      }}
                      className="inline-flex items-center gap-2 text-sm font-bold text-[#111111]"
                    >
                      {localMuted || masterMuted ? (
                        <VolumeX className="w-4 h-4 text-[#111111]/45" />
                      ) : (
                        <Volume2 className="w-4 h-4 text-[#111111]" />
                      )}
                      Volume
                    </button>
                    <span className="font-mono tabular-nums text-xs font-bold text-[#111111]">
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
                    aria-label="Volume"
                    className="soundlink-slider"
                  />
                </div>

                <div className="space-y-1.5 border-t-2 border-[#111111]/10 pt-4">
                  <div className="flex items-center justify-between text-xs font-bold">
                    <span className="text-[#111111]/70">Timing adjustment</span>
                    <span className="font-mono tabular-nums text-[#111111]">{syncOffsetMs} ms</span>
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
