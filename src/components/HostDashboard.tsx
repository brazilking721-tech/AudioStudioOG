import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  FileAudio,
  Headphones,
  Info,
  Mic,
  MonitorSpeaker,
  Play,
  QrCode,
  Radio,
  Square,
  Trash2,
  Volume2,
  VolumeX,
  Waves,
  X,
} from 'lucide-react';
import { AudioStudioEngine, listAudioInputDevices } from '../audio/audioStudio';
import { detectDeviceCapabilities } from '../audio/capabilities';
import {
  applySenderQualityParams,
  computeAdaptiveMultiplier,
  readPeerStats,
  sendDataChannelMessage,
  tuneOpusSdp,
  type StatsSnapshotState,
} from '../audio/webrtcEngine';
import {
  DEFAULT_STUDIO_SETTINGS,
  QUALITY_PRESETS,
  type AudioSourceKind,
  type DataChannelMessage,
  type HostSessionSnapshot,
  type IceServerConfig,
  type PeerTelemetry,
  type ReceiverInfo,
  type ServerToClientMessage,
  type StudioEqSettings,
} from '../types/protocol';
import { AudioStudioPanel } from './AudioStudioPanel';
import { AudioVisualizer } from './AudioVisualizer';
import { HardwarePanel } from './HardwarePanel';
import { QrCodePanel } from './QrCodePanel';

type NavTab = 'broadcast' | 'pair' | 'studio' | 'hardware';

interface ReceiverEntry extends ReceiverInfo {
  volume: number; // 0..1.5
  muted: boolean;
  syncOffsetMs: number; // 0..500
  telemetry: PeerTelemetry;
  adaptiveMultiplier: number;
  clockOffsetMs: number | null;
}

interface PeerRuntime {
  pc: RTCPeerConnection;
  dc: RTCDataChannel | null;
  sender: RTCRtpSender | null;
  statsState: StatsSnapshotState;
  prevPacketsLost: number;
  adaptiveMultiplier: number;
  iceRestarted: boolean;
}

const DEFAULT_TELEMETRY: PeerTelemetry = {
  connectionState: 'awaiting-approval',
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

interface HostDashboardProps {
  onOpenReceiverPreview: (code: string, token: string) => void;
}

export function HostDashboard({ onOpenReceiverPreview }: HostDashboardProps) {
  const [caps] = useState(() => detectDeviceCapabilities());
  const [activeTab, setActiveTab] = useState<NavTab>('broadcast');
  const [signalingState, setSignalingState] = useState<'connecting' | 'connected' | 'disconnected'>('connecting');
  const [session, setSession] = useState<HostSessionSnapshot | null>(null);
  const [serverClockOffsetMs, setServerClockOffsetMs] = useState<number | null>(null);

  const [selectedSource, setSelectedSource] = useState<AudioSourceKind>(() =>
    caps.systemAudioLevel === 'supported'
      ? 'system'
      : caps.hasGetDisplayMedia && !caps.isMobile
        ? 'tab'
        : 'tone',
  );
  const [inputDevices, setInputDevices] = useState<MediaDeviceInfo[]>([]);
  const [selectedInputId, setSelectedInputId] = useState<string>('');
  const [selectedFile, setSelectedFile] = useState<File | null>(null);

  const [streaming, setStreaming] = useState(false);
  const [activeSourceLabel, setActiveSourceLabel] = useState<string>('None');
  const [streamError, setStreamError] = useState<string | null>(null);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);
  const [peakReductionDb, setPeakReductionDb] = useState(0);

  const [studioSettings, setStudioSettings] = useState<StudioEqSettings>(DEFAULT_STUDIO_SETTINGS);
  const [receivers, setReceivers] = useState<ReceiverEntry[]>([]);
  const [hasTurn, setHasTurn] = useState(false);

  const studioRef = useRef<AudioStudioEngine | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const hostTokenRef = useRef<string>('');
  const sessionRef = useRef<HostSessionSnapshot | null>(null);
  const peersRef = useRef<Map<string, PeerRuntime>>(new Map());
  const iceConfigRef = useRef<IceServerConfig>({
    iceServers: [{ urls: 'stun:stun.l.google.com:19302' }],
    hasTurn: false,
  });
  const settingsRef = useRef<StudioEqSettings>(DEFAULT_STUDIO_SETTINGS);
  const streamingRef = useRef(false);
  const receiversRef = useRef<ReceiverEntry[]>([]);
  const reconnectTimerRef = useRef<number | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  sessionRef.current = session;
  settingsRef.current = studioSettings;
  streamingRef.current = streaming;
  receiversRef.current = receivers;

  // Initialize AudioStudioEngine
  useEffect(() => {
    const engine = new AudioStudioEngine();
    engine.onSourceEnded = (reason) => {
      setStreaming(false);
      setActiveSourceLabel('None');
      setStatusNotice(reason);
      if (wsRef.current?.readyState === WebSocket.OPEN && sessionRef.current) {
        wsRef.current.send(
          JSON.stringify({
            type: 'host:stream-status',
            sessionId: sessionRef.current.sessionId,
            hostToken: hostTokenRef.current,
            streaming: false,
            sourceLabel: 'None',
          }),
        );
      }
      broadcastControlUpdate({ streaming: false });
    };
    studioRef.current = engine;

    // Fetch ICE server config
    fetch('/api/ice-config')
      .then((res) => res.json())
      .then((data: IceServerConfig) => {
        if (data?.iceServers?.length) {
          iceConfigRef.current = data;
          setHasTurn(Boolean(data.hasTurn));
        }
      })
      .catch(() => {
        // Fallback STUN remains active
      });

    // Populate audio inputs
    listAudioInputDevices()
      .then((list) => {
        setInputDevices(list);
        if (list[0]) setSelectedInputId(list[0].deviceId);
      })
      .catch(() => {
        // Permission not granted yet
      });

    return () => {
      if (reconnectTimerRef.current !== null) window.clearTimeout(reconnectTimerRef.current);
      peersRef.current.forEach((p) => {
        p.dc?.close();
        p.pc.close();
      });
      peersRef.current.clear();
      wsRef.current?.close();
      engine.dispose();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Apply studio DSP changes live + sync quality/master volume over DataChannels
  useEffect(() => {
    studioRef.current?.applySettings(studioSettings);
    broadcastControlUpdate({
      qualityMode: studioSettings.qualityMode,
      masterVolume: studioSettings.masterVolume,
      masterMuted: studioSettings.masterMuted,
    });
    peersRef.current.forEach((runtime) => {
      if (runtime.sender) {
        void applySenderQualityParams(
          runtime.sender,
          studioSettings.qualityMode,
          runtime.adaptiveMultiplier,
        );
      }
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [studioSettings]);

  const broadcastControlUpdate = useCallback(
    (state: Partial<{
      volume: number;
      muted: boolean;
      syncOffsetMs: number;
      qualityMode: StudioEqSettings['qualityMode'];
      masterVolume: number;
      masterMuted: boolean;
      streaming: boolean;
    }>) => {
      peersRef.current.forEach((runtime) => {
        sendDataChannelMessage(runtime.dc, { type: 'control:update', state });
      });
    },
    [],
  );

  const sendStreamStatus = useCallback((isStreaming: boolean, label: string) => {
    if (wsRef.current?.readyState === WebSocket.OPEN && sessionRef.current && hostTokenRef.current) {
      wsRef.current.send(
        JSON.stringify({
          type: 'host:stream-status',
          sessionId: sessionRef.current.sessionId,
          hostToken: hostTokenRef.current,
          streaming: isStreaming,
          sourceLabel: label,
        }),
      );
    }
    broadcastControlUpdate({ streaming: isStreaming });
  }, [broadcastControlUpdate]);

  const cleanupPeer = useCallback((receiverId: string) => {
    const runtime = peersRef.current.get(receiverId);
    if (runtime) {
      runtime.dc?.close();
      runtime.pc.close();
      peersRef.current.delete(receiverId);
    }
  }, []);

  const createOfferForPeer = useCallback(
    async (receiverId: string, runtime: PeerRuntime, iceRestart = false) => {
      const ws = wsRef.current;
      if (!ws || ws.readyState !== WebSocket.OPEN) return;

      const offer = await runtime.pc.createOffer({ iceRestart });
      const tunedSdp = offer.sdp
        ? tuneOpusSdp(offer.sdp, settingsRef.current.qualityMode)
        : offer.sdp;
      await runtime.pc.setLocalDescription({ type: offer.type, sdp: tunedSdp });

      ws.send(
        JSON.stringify({
          type: 'signal:relay',
          targetId: receiverId,
          payload: { kind: 'offer', sdp: runtime.pc.localDescription },
        }),
      );
    },
    [],
  );

  const establishPeerForReceiver = useCallback(
    async (receiverId: string) => {
      const ws = wsRef.current;
      if (!ws || ws.readyState !== WebSocket.OPEN) return;
      cleanupPeer(receiverId);

      const pc = new RTCPeerConnection({ iceServers: iceConfigRef.current.iceServers });
      const dc = pc.createDataChannel('soundlink-control', { ordered: true });
      const outStream = studioRef.current?.getOutputStream();
      const audioTrack = outStream?.getAudioTracks()[0] ?? null;

      let sender: RTCRtpSender | null = null;
      if (audioTrack && outStream) {
        sender = pc.addTrack(audioTrack, outStream);
      } else {
        // Reserve sendonly audio transceiver so adding audio later is seamless
        const transceiver = pc.addTransceiver('audio', { direction: 'sendonly' });
        sender = transceiver.sender;
      }

      const runtime: PeerRuntime = {
        pc,
        dc,
        sender,
        statsState: { prevBytes: 0, prevTimestamp: 0 },
        prevPacketsLost: 0,
        adaptiveMultiplier: 1,
        iceRestarted: false,
      };
      peersRef.current.set(receiverId, runtime);

      pc.onicecandidate = (event) => {
        if (event.candidate && ws.readyState === WebSocket.OPEN) {
          ws.send(
            JSON.stringify({
              type: 'signal:relay',
              targetId: receiverId,
              payload: { kind: 'ice-candidate', candidate: event.candidate.toJSON() },
            }),
          );
        }
      };

      pc.onconnectionstatechange = () => {
        const state = pc.connectionState;
        setReceivers((prev) =>
          prev.map((r) =>
            r.receiverId === receiverId
              ? {
                  ...r,
                  telemetry: {
                    ...r.telemetry,
                    connectionState: state,
                    iceConnectionState: pc.iceConnectionState,
                  },
                }
              : r,
          ),
        );
        if (state === 'connected') {
          runtime.iceRestarted = false;
          if (runtime.sender) {
            void applySenderQualityParams(
              runtime.sender,
              settingsRef.current.qualityMode,
              runtime.adaptiveMultiplier,
            );
          }
        } else if (state === 'failed' && !runtime.iceRestarted) {
          runtime.iceRestarted = true;
          void createOfferForPeer(receiverId, runtime, true);
        }
      };

      dc.onopen = () => {
        const rec = receiversRef.current.find((r) => r.receiverId === receiverId);
        sendDataChannelMessage(dc, {
          type: 'control:update',
          state: {
            volume: rec?.volume ?? 1,
            muted: rec?.muted ?? false,
            syncOffsetMs: rec?.syncOffsetMs ?? 0,
            qualityMode: settingsRef.current.qualityMode,
            masterVolume: settingsRef.current.masterVolume,
            masterMuted: settingsRef.current.masterMuted,
            streaming: streamingRef.current,
          },
        });
        sendDataChannelMessage(dc, { type: 'dc:ping', sentAt: performance.now() });
        setReceivers((prev) =>
          prev.map((r) =>
            r.receiverId === receiverId
              ? { ...r, telemetry: { ...r.telemetry, dcOpen: true } }
              : r,
          ),
        );
      };

      dc.onclose = () => {
        setReceivers((prev) =>
          prev.map((r) =>
            r.receiverId === receiverId
              ? { ...r, telemetry: { ...r.telemetry, dcOpen: false } }
              : r,
          ),
        );
      };

      dc.onmessage = (ev) => {
        try {
          const msg = JSON.parse(String(ev.data)) as DataChannelMessage;
          if (msg.type === 'dc:pong') {
            const rtt = Math.max(0, Math.round((performance.now() - msg.sentAt) * 10) / 10);
            const clockOffset = Math.round(msg.receivedAt - (Date.now() - rtt / 2));
            setReceivers((prev) =>
              prev.map((r) =>
                r.receiverId === receiverId
                  ? {
                      ...r,
                      clockOffsetMs: clockOffset,
                      telemetry: {
                        ...r.telemetry,
                        clockOffsetMs: clockOffset,
                        rttMs: r.telemetry.rttMs ?? rtt,
                      },
                    }
                  : r,
              ),
            );
          } else if (msg.type === 'receiver:name') {
            setReceivers((prev) =>
              prev.map((r) =>
                r.receiverId === receiverId
                  ? { ...r, deviceName: msg.deviceName.slice(0, 36) }
                  : r,
              ),
            );
          } else if (msg.type === 'receiver:telemetry') {
            setReceivers((prev) =>
              prev.map((r) =>
                r.receiverId === receiverId
                  ? {
                      ...r,
                      telemetry: {
                        ...r.telemetry,
                        rttMs: msg.rttMs ?? r.telemetry.rttMs,
                        jitterMs: msg.jitterMs ?? r.telemetry.jitterMs,
                        packetsLost: msg.packetsLost ?? r.telemetry.packetsLost,
                        bitrateKbps: msg.bitrateKbps ?? r.telemetry.bitrateKbps,
                        codec: msg.codec ?? r.telemetry.codec,
                        candidateType: msg.candidateType ?? r.telemetry.candidateType,
                      },
                    }
                  : r,
              ),
            );
          }
        } catch {
          // ignore
        }
      };

      await createOfferForPeer(receiverId, runtime, false);
    },
    [cleanupPeer, createOfferForPeer],
  );

  // Signaling WebSocket connection with automatic reconnection
  const connectSignaling = useCallback(() => {
    setSignalingState('connecting');
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(`${proto}//${window.location.host}/ws`);
    wsRef.current = ws;

    ws.onopen = () => {
      setSignalingState('connected');
      ws.send(
        JSON.stringify({
          type: 'host:create',
          hostName: `${caps.osName} Studio`,
          clientOrigin: window.location.origin,
        }),
      );
      ws.send(JSON.stringify({ type: 'sync:ping', clientSentAt: Date.now() }));
    };

    ws.onmessage = async (event) => {
      let msg: ServerToClientMessage;
      try {
        msg = JSON.parse(String(event.data)) as ServerToClientMessage;
      } catch {
        return;
      }

      switch (msg.type) {
        case 'host:created':
          hostTokenRef.current = msg.hostToken;
          setSession(msg.session);
          setReceivers([]);
          break;

        case 'host:regenerated':
          setSession(msg.session);
          break;

        case 'sync:pong': {
          const now = Date.now();
          const rtt = Math.max(0, now - msg.clientSentAt);
          setServerClockOffsetMs(Math.round(msg.serverTime - (now - rtt / 2)));
          break;
        }

        case 'host:receiver-request':
          setReceivers((prev) => {
            if (prev.some((r) => r.receiverId === msg.receiver.receiverId)) return prev;
            return [
              ...prev,
              {
                ...msg.receiver,
                volume: 1,
                muted: false,
                syncOffsetMs: 0,
                telemetry: { ...DEFAULT_TELEMETRY },
                adaptiveMultiplier: 1,
                clockOffsetMs: null,
              },
            ];
          });
          break;

        case 'host:receiver-approved':
          setReceivers((prev) =>
            prev.map((r) =>
              r.receiverId === msg.receiverId
                ? {
                    ...r,
                    approved: true,
                    telemetry: { ...r.telemetry, connectionState: 'connecting' },
                  }
                : r,
            ),
          );
          await establishPeerForReceiver(msg.receiverId);
          break;

        case 'host:receiver-left':
          cleanupPeer(msg.receiverId);
          setReceivers((prev) => prev.filter((r) => r.receiverId !== msg.receiverId));
          break;

        case 'signal:relay': {
          const runtime = peersRef.current.get(msg.fromId);
          if (!runtime) return;
          if (msg.payload.kind === 'answer' && msg.payload.sdp) {
            await runtime.pc.setRemoteDescription(msg.payload.sdp);
          } else if (msg.payload.kind === 'ice-candidate' && msg.payload.candidate) {
            try {
              await runtime.pc.addIceCandidate(msg.payload.candidate);
            } catch {
              // ignore stale candidate
            }
          }
          break;
        }

        case 'error':
          setStreamError(msg.message);
          break;
      }
    };

    ws.onclose = () => {
      setSignalingState('disconnected');
      if (reconnectTimerRef.current !== null) window.clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = window.setTimeout(() => {
        connectSignaling();
      }, 2500);
    };
  }, [caps.osName, cleanupPeer, establishPeerForReceiver]);

  useEffect(() => {
    connectSignaling();
  }, [connectSignaling]);

  // Poll real outbound WebRTC stats + adaptive bitrate + limiter reduction
  useEffect(() => {
    const timer = window.setInterval(async () => {
      if (studioRef.current) {
        setPeakReductionDb(studioRef.current.getPeakReductionDb());
      }
      for (const [receiverId, runtime] of peersRef.current.entries()) {
        if (runtime.pc.connectionState !== 'connected') continue;
        try {
          const { telemetry: partial, nextState } = await readPeerStats(
            runtime.pc,
            'outbound',
            runtime.statsState,
          );
          runtime.statsState = nextState;

          const lost = partial.packetsLost ?? runtime.prevPacketsLost;
          const lostDelta = Math.max(0, lost - runtime.prevPacketsLost);
          runtime.prevPacketsLost = lost;

          const nextMult = computeAdaptiveMultiplier(
            lostDelta,
            partial.rttMs ?? null,
            runtime.adaptiveMultiplier,
          );
          if (nextMult !== runtime.adaptiveMultiplier && runtime.sender) {
            runtime.adaptiveMultiplier = nextMult;
            void applySenderQualityParams(
              runtime.sender,
              settingsRef.current.qualityMode,
              nextMult,
            );
          }

          setReceivers((prev) =>
            prev.map((r) =>
              r.receiverId === receiverId
                ? {
                    ...r,
                    adaptiveMultiplier: nextMult,
                    telemetry: {
                      ...r.telemetry,
                      ...partial,
                      dcOpen: runtime.dc?.readyState === 'open',
                    },
                  }
                : r,
            ),
          );
        } catch {
          // ignore transient stats failure
        }
      }
    }, 1500);
    return () => window.clearInterval(timer);
  }, []);

  const pushTrackToAllPeers = useCallback(async (track: MediaStreamTrack | null) => {
    const tasks: Promise<void>[] = [];
    peersRef.current.forEach((runtime) => {
      if (runtime.sender) {
        tasks.push(
          runtime.sender.replaceTrack(track).then(() => {
            if (track && runtime.sender) {
              return applySenderQualityParams(
                runtime.sender,
                settingsRef.current.qualityMode,
                runtime.adaptiveMultiplier,
              );
            }
          }),
        );
      }
    });
    await Promise.allSettled(tasks);
  }, []);

  const startStreaming = useCallback(
    async (overrideSource?: AudioSourceKind) => {
      const engine = studioRef.current;
      if (!engine) return;
      const source = overrideSource ?? selectedSource;
      setStreamError(null);
      setStatusNotice(null);

      try {
        let outStream: MediaStream;
        if (source === 'system') {
          outStream = await engine.startSystemOrTabCapture('system');
        } else if (source === 'tab') {
          outStream = await engine.startSystemOrTabCapture('tab');
        } else if (source === 'input') {
          const chosen = inputDevices.find((d) => d.deviceId === selectedInputId);
          outStream = await engine.startAudioInput(selectedInputId || undefined, chosen?.label);
          // Refresh device labels after permission grant
          listAudioInputDevices()
            .then((list) => setInputDevices(list))
            .catch(() => {});
        } else if (source === 'file') {
          if (!selectedFile) {
            fileInputRef.current?.click();
            return;
          }
          outStream = await engine.startLocalFile(selectedFile);
        } else {
          outStream = await engine.startTestTone();
        }

        const audioTrack = outStream.getAudioTracks()[0] ?? null;
        await pushTrackToAllPeers(audioTrack);
        const label = engine.getSourceInfo()?.label ?? 'Live Audio';
        setStreaming(true);
        setActiveSourceLabel(label);
        sendStreamStatus(true, label);
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Unable to start audio capture.';
        setStreamError(msg);
      }
    },
    [inputDevices, pushTrackToAllPeers, selectedFile, selectedInputId, selectedSource, sendStreamStatus],
  );

  const stopStreaming = useCallback(async () => {
    studioRef.current?.stopCurrentSource();
    await pushTrackToAllPeers(null);
    setStreaming(false);
    setActiveSourceLabel('None');
    sendStreamStatus(false, 'None');
  }, [pushTrackToAllPeers, sendStreamStatus]);

  const regenerateCode = useCallback(() => {
    if (wsRef.current?.readyState === WebSocket.OPEN && sessionRef.current && hostTokenRef.current) {
      wsRef.current.send(
        JSON.stringify({
          type: 'host:regenerate',
          sessionId: sessionRef.current.sessionId,
          hostToken: hostTokenRef.current,
          clientOrigin: window.location.origin,
        }),
      );
    }
  }, []);

  const approveReceiver = useCallback((receiverId: string) => {
    if (wsRef.current?.readyState === WebSocket.OPEN && sessionRef.current && hostTokenRef.current) {
      wsRef.current.send(
        JSON.stringify({
          type: 'host:approve',
          sessionId: sessionRef.current.sessionId,
          hostToken: hostTokenRef.current,
          receiverId,
        }),
      );
    }
  }, []);

  const declineReceiver = useCallback((receiverId: string) => {
    if (wsRef.current?.readyState === WebSocket.OPEN && sessionRef.current && hostTokenRef.current) {
      wsRef.current.send(
        JSON.stringify({
          type: 'host:decline',
          sessionId: sessionRef.current.sessionId,
          hostToken: hostTokenRef.current,
          receiverId,
        }),
      );
      setReceivers((prev) => prev.filter((r) => r.receiverId !== receiverId));
    }
  }, []);

  const kickReceiver = useCallback(
    (receiverId: string) => {
      if (wsRef.current?.readyState === WebSocket.OPEN && sessionRef.current && hostTokenRef.current) {
        wsRef.current.send(
          JSON.stringify({
            type: 'host:kick',
            sessionId: sessionRef.current.sessionId,
            hostToken: hostTokenRef.current,
            receiverId,
          }),
        );
      }
      cleanupPeer(receiverId);
      setReceivers((prev) => prev.filter((r) => r.receiverId !== receiverId));
    },
    [cleanupPeer],
  );

  const updateReceiverControl = useCallback(
    (receiverId: string, patch: Partial<Pick<ReceiverEntry, 'volume' | 'muted' | 'syncOffsetMs'>>) => {
      setReceivers((prev) =>
        prev.map((r) => (r.receiverId === receiverId ? { ...r, ...patch } : r)),
      );
      const runtime = peersRef.current.get(receiverId);
      if (runtime) {
        sendDataChannelMessage(runtime.dc, { type: 'control:update', state: patch });
      }
    },
    [],
  );

  const handleFileChange = async (file: File | null) => {
    if (!file) return;
    setSelectedFile(file);
    setSelectedSource('file');
    if (streaming) {
      studioRef.current?.stopCurrentSource();
    }
    try {
      const outStream = await studioRef.current!.startLocalFile(file);
      await pushTrackToAllPeers(outStream.getAudioTracks()[0] ?? null);
      setStreaming(true);
      setActiveSourceLabel(file.name);
      sendStreamStatus(true, file.name);
      setStreamError(null);
    } catch (err) {
      setStreamError(err instanceof Error ? err.message : 'Unable to play selected file.');
    }
  };

  const pendingReceivers = receivers.filter((r) => !r.approved);
  const approvedReceivers = receivers.filter((r) => r.approved);
  const connectedCount = approvedReceivers.filter(
    (r) => r.telemetry.connectionState === 'connected',
  ).length;

  const avgRttMs = useMemo(() => {
    const vals = approvedReceivers
      .map((r) => r.telemetry.rttMs)
      .filter((v): v is number => v !== null);
    if (vals.length === 0) return null;
    return Math.round((vals.reduce((a, b) => a + b, 0) / vals.length) * 10) / 10;
  }, [approvedReceivers]);

  const totalBitrateKbps = useMemo(() => {
    const vals = approvedReceivers
      .map((r) => r.telemetry.bitrateKbps)
      .filter((v): v is number => v !== null);
    if (vals.length === 0) return null;
    return vals.reduce((a, b) => a + b, 0);
  }, [approvedReceivers]);

  const navItems: { id: NavTab; label: string }[] = [
    { id: 'broadcast', label: 'Broadcast' },
    { id: 'pair', label: 'Pair' },
    { id: 'studio', label: 'Studio' },
    { id: 'hardware', label: 'Hardware' },
  ];

  const sourceOptions: { id: AudioSourceKind; label: string; desc: string; icon: typeof MonitorSpeaker }[] = [
    { id: 'system', label: 'System Audio', desc: 'Entire computer output', icon: MonitorSpeaker },
    { id: 'tab', label: 'Browser Tab', desc: 'Movies, lectures, web apps', icon: Radio },
    { id: 'input', label: 'Audio Input', desc: 'Virtual cable or mic', icon: Mic },
    { id: 'file', label: 'Local File', desc: 'MP3, WAV, M4A, WebM', icon: FileAudio },
    { id: 'tone', label: 'Sync Pulse', desc: 'Test multi-device timing', icon: Waves },
  ];

  return (
    <div className="min-h-screen bg-[#09090B] text-zinc-100 flex flex-col">
      {/* Hidden local file input */}
      <input
        ref={fileInputRef}
        type="file"
        accept="audio/*,video/mp4,video/webm"
        className="hidden"
        onChange={(e) => {
          void handleFileChange(e.target.files?.[0] ?? null);
          e.target.value = '';
        }}
      />

      {/* Strict 3-zone Top Bar Contract */}
      <header className="sticky top-0 z-30 h-16 px-4 sm:px-8 flex items-center justify-between gap-8 border-b border-white/[0.08] bg-[#09090B]/85 backdrop-blur-md">
        <button
          type="button"
          onClick={() => setActiveTab('broadcast')}
          className="font-display font-semibold text-lg tracking-tight text-zinc-50 whitespace-nowrap shrink-0"
        >
          SoundLink
        </button>

        <nav className="hidden md:flex items-center gap-7 text-sm font-medium">
          {navItems.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setActiveTab(item.id)}
              className={`py-1 whitespace-nowrap shrink-0 border-b transition-colors ${
                activeTab === item.id
                  ? 'text-zinc-50 border-lime-400'
                  : 'text-zinc-400 border-transparent hover:text-zinc-100'
              }`}
            >
              {item.label}
            </button>
          ))}
        </nav>

        <div className="flex items-center shrink-0">
          {streaming ? (
            <button
              type="button"
              onClick={() => void stopStreaming()}
              className="min-h-[40px] px-4 py-2 rounded-lg bg-zinc-100 text-zinc-950 text-xs sm:text-sm font-semibold hover:bg-white transition-colors inline-flex items-center gap-2 whitespace-nowrap shrink-0"
            >
              <Square className="w-3.5 h-3.5 fill-current" />
              Stop Streaming
            </button>
          ) : (
            <button
              type="button"
              onClick={() => void startStreaming()}
              className="min-h-[40px] px-4 py-2 rounded-lg bg-lime-400 text-zinc-950 text-xs sm:text-sm font-semibold hover:bg-lime-300 transition-colors inline-flex items-center gap-2 whitespace-nowrap shrink-0"
            >
              <Play className="w-3.5 h-3.5 fill-current" />
              Start Streaming
            </button>
          )}
        </div>
      </header>

      {/* Mobile navigation row */}
      <nav className="md:hidden grid grid-cols-4 border-b border-white/[0.08] bg-[#09090B]">
        {navItems.map((item) => (
          <button
            key={item.id}
            type="button"
            onClick={() => setActiveTab(item.id)}
            className={`min-h-[44px] text-xs font-medium border-b-2 transition-colors whitespace-nowrap ${
              activeTab === item.id
                ? 'text-lime-400 border-lime-400'
                : 'text-zinc-400 border-transparent'
            }`}
          >
            {item.label}
          </button>
        ))}
      </nav>

      <main className="flex-1 w-full max-w-[1280px] mx-auto px-4 sm:px-8 py-8 space-y-8">
        {/* Pending receiver approval banner */}
        {pendingReceivers.length > 0 && (
          <section className="rounded-xl border border-lime-400/40 bg-lime-400/[0.07] p-4 space-y-3">
            <p className="text-xs font-medium text-lime-300">
              {pendingReceivers.length === 1
                ? 'New device requesting to connect'
                : `${pendingReceivers.length} devices requesting to connect`}
            </p>
            <div className="divide-y divide-white/[0.08]">
              {pendingReceivers.map((req) => (
                <div
                  key={req.receiverId}
                  className="py-2.5 flex flex-wrap items-center justify-between gap-3"
                >
                  <div>
                    <p className="text-sm font-medium text-zinc-50">{req.deviceName}</p>
                    <p className="text-xs text-zinc-400">{req.userAgentSummary}</p>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => declineReceiver(req.receiverId)}
                      className="min-h-[38px] px-3.5 py-1.5 rounded-lg border border-white/15 text-xs font-medium text-zinc-200 hover:bg-white/[0.08] inline-flex items-center gap-1.5"
                    >
                      <X className="w-3.5 h-3.5" />
                      Decline
                    </button>
                    <button
                      type="button"
                      onClick={() => approveReceiver(req.receiverId)}
                      className="min-h-[38px] px-3.5 py-1.5 rounded-lg bg-lime-400 text-zinc-950 text-xs font-semibold hover:bg-lime-300 inline-flex items-center gap-1.5"
                    >
                      <Check className="w-3.5 h-3.5" />
                      Approve
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </section>
        )}

        {activeTab === 'broadcast' && (
          <div className="space-y-8">
            {/* Hero / Signal Console Split */}
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
              <section className="lg:col-span-8 glass-panel rounded-2xl p-6 flex flex-col justify-between gap-6">
                <div className="flex flex-wrap items-start justify-between gap-4">
                  <div className="space-y-1">
                    <div className="flex items-center gap-2 text-xs text-zinc-400">
                      <span className={streaming ? 'text-lime-400 font-medium' : 'text-zinc-400'}>
                        {streaming ? 'Streaming Live' : 'Standby'}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>
                        {signalingState === 'connected'
                          ? 'Signaling ready'
                          : signalingState === 'connecting'
                            ? 'Connecting signaling'
                            : 'Signaling offline'}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>{QUALITY_PRESETS[studioSettings.qualityMode].label}</span>
                    </div>
                    <h1 className="font-display text-2xl sm:text-3xl font-semibold text-zinc-50 tracking-tight text-balance">
                      {streaming ? activeSourceLabel : 'Wireless Multi-Device Audio'}
                    </h1>
                  </div>

                  <button
                    type="button"
                    onClick={() => setActiveTab('pair')}
                    className="min-h-[38px] px-3.5 py-1.5 rounded-lg border border-white/12 text-xs font-medium text-zinc-200 hover:bg-white/[0.06] inline-flex items-center gap-2 whitespace-nowrap shrink-0"
                  >
                    <QrCode className="w-3.5 h-3.5 text-lime-400" />
                    Pair device
                  </button>
                </div>

                <AudioVisualizer
                  analyser={studioRef.current?.getAnalyser() ?? null}
                  active={streaming}
                  height={148}
                  barCount={52}
                  idleLabel="Choose an audio source below and press Start Streaming"
                />

                {/* Master volume strip */}
                <div className="flex flex-col sm:flex-row sm:items-center gap-4 border-t border-white/[0.08] pt-4">
                  <button
                    type="button"
                    onClick={() =>
                      setStudioSettings((s) => ({ ...s, masterMuted: !s.masterMuted }))
                    }
                    className="min-h-[38px] inline-flex items-center gap-2 text-sm font-medium text-zinc-200 shrink-0"
                  >
                    {studioSettings.masterMuted ? (
                      <VolumeX className="w-4 h-4 text-zinc-500" />
                    ) : (
                      <Volume2 className="w-4 h-4 text-lime-400" />
                    )}
                    Master output
                  </button>
                  <div className="flex-1 min-w-[160px]">
                    <input
                      type="range"
                      min={0}
                      max={1.5}
                      step={0.01}
                      value={studioSettings.masterVolume}
                      onChange={(e) =>
                        setStudioSettings((s) => ({ ...s, masterVolume: Number(e.target.value) }))
                      }
                      aria-label="Master stream volume"
                      className="soundlink-slider"
                    />
                  </div>
                  <span className="font-mono tabular-nums text-sm text-zinc-300 w-12 text-right shrink-0">
                    {studioSettings.masterMuted
                      ? '0%'
                      : `${Math.round(studioSettings.masterVolume * 100)}%`}
                  </span>
                </div>
              </section>

              {/* Quick Pair Card */}
              <section className="lg:col-span-4 glass-panel rounded-2xl p-6 flex flex-col justify-between gap-5">
                <div className="space-y-1">
                  <p className="text-xs text-zinc-400">Quick pairing</p>
                  <h2 className="font-display text-xl font-semibold text-zinc-50">
                    Add a receiver
                  </h2>
                  <p className="text-xs text-zinc-400 leading-relaxed">
                    Open SoundLink on your phone and enter this temporary 6-digit code, or open the QR view.
                  </p>
                </div>

                <div className="py-4 px-4 rounded-xl bg-black/45 border border-white/[0.08] text-center space-y-1">
                  <p className="font-mono tabular-nums text-3xl sm:text-4xl font-semibold tracking-[0.22em] text-zinc-50">
                    {session
                      ? `${session.pairingCode.slice(0, 3)} ${session.pairingCode.slice(3)}`
                      : '--- ---'}
                  </p>
                  <p className="text-xs text-zinc-500">
                    {session ? 'Expires automatically · Approval required' : 'Waiting for signaling server'}
                  </p>
                </div>

                <div className="space-y-2.5">
                  <button
                    type="button"
                    onClick={() => setActiveTab('pair')}
                    className="w-full min-h-[42px] px-4 py-2 rounded-lg bg-white/[0.07] hover:bg-white/[0.11] text-sm font-medium text-zinc-100 transition-colors"
                  >
                    Show QR code
                  </button>
                  {session && (
                    <a
                      href={session.pairingUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="w-full min-h-[40px] px-4 py-2 rounded-lg text-xs font-medium text-lime-300 hover:bg-lime-400/10 transition-colors flex items-center justify-center"
                    >
                      Open receiver in new tab
                    </a>
                  )}
                </div>
              </section>
            </div>

            {/* Full-width 4-column live telemetry bar (honest — never fabricated) */}
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-6 border-y border-white/[0.08] py-5">
              <div>
                <p className="text-xs text-zinc-500">Connected receivers</p>
                <p className="font-mono tabular-nums text-2xl font-medium text-zinc-50 mt-1">
                  {connectedCount}
                  <span className="text-sm text-zinc-500 font-normal">
                    {' '}
                    / {approvedReceivers.length} paired
                  </span>
                </p>
              </div>
              <div>
                <p className="text-xs text-zinc-500">Average latency (RTT)</p>
                <p className="font-mono tabular-nums text-2xl font-medium text-zinc-50 mt-1">
                  {avgRttMs !== null ? `${avgRttMs} ms` : '—'}
                </p>
              </div>
              <div>
                <p className="text-xs text-zinc-500">Total audio bitrate</p>
                <p className="font-mono tabular-nums text-2xl font-medium text-zinc-50 mt-1">
                  {totalBitrateKbps !== null ? `${totalBitrateKbps} kbps` : '—'}
                </p>
              </div>
              <div>
                <p className="text-xs text-zinc-500">Network / NAT mode</p>
                <p className="font-mono tabular-nums text-2xl font-medium text-zinc-50 mt-1">
                  {hasTurn ? 'STUN + TURN' : 'P2P STUN'}
                </p>
              </div>
            </div>

            {/* Audio Source Picker */}
            <section className="space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-2">
                <div>
                  <h2 className="font-display text-lg font-semibold text-zinc-50">
                    Audio Source
                  </h2>
                  <p className="text-xs text-zinc-400">
                    {caps.systemAudioSupportNote}
                  </p>
                </div>
                {serverClockOffsetMs !== null && (
                  <span className="text-xs font-mono tabular-nums text-zinc-500 shrink-0">
                    Clock offset {serverClockOffsetMs} ms
                  </span>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
                {sourceOptions.map((opt) => {
                  const Icon = opt.icon;
                  const active = selectedSource === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => {
                        setSelectedSource(opt.id);
                        setStreamError(null);
                        if (opt.id === 'file') {
                          fileInputRef.current?.click();
                        } else if (streaming) {
                          void startStreaming(opt.id);
                        }
                      }}
                      className={`text-left p-4 rounded-xl border transition-colors ${
                        active
                          ? 'bg-lime-400/10 border-lime-400/50'
                          : 'bg-white/[0.02] border-white/[0.08] hover:bg-white/[0.05]'
                      }`}
                    >
                      <Icon className={`w-4 h-4 mb-2.5 ${active ? 'text-lime-400' : 'text-zinc-400'}`} />
                      <p className="text-sm font-medium text-zinc-100">{opt.label}</p>
                      <p className="text-xs text-zinc-500 mt-0.5">{opt.desc}</p>
                    </button>
                  );
                })}
              </div>

              {selectedSource === 'input' && (
                <div className="flex flex-wrap items-center gap-3 pt-1">
                  <label className="text-xs text-zinc-400" htmlFor="audio-input-select">
                    Input device:
                  </label>
                  <select
                    id="audio-input-select"
                    value={selectedInputId}
                    onChange={(e) => setSelectedInputId(e.target.value)}
                    className="h-10 rounded-lg bg-[#141418] border border-white/12 px-3 text-xs text-zinc-100 min-w-[240px]"
                  >
                    {inputDevices.length === 0 ? (
                      <option value="">Default system microphone / input</option>
                    ) : (
                      inputDevices.map((dev, idx) => (
                        <option key={dev.deviceId || idx} value={dev.deviceId}>
                          {dev.label || `Audio Input ${idx + 1}`}
                        </option>
                      ))
                    )}
                  </select>
                </div>
              )}

              {streamError && (
                <div className="p-3.5 rounded-xl bg-red-500/10 border border-red-500/30 text-xs text-red-200 leading-relaxed flex items-start gap-2.5">
                  <Info className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>{streamError}</span>
                </div>
              )}

              {statusNotice && !streamError && (
                <div className="p-3.5 rounded-xl bg-white/[0.04] border border-white/[0.08] text-xs text-zinc-300">
                  {statusNotice}
                </div>
              )}
            </section>

            {/* Connected Receivers & Per-Device Sync Controls */}
            <section className="space-y-4">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Headphones className="w-4 h-4 text-lime-400" />
                  <h2 className="font-display text-lg font-semibold text-zinc-50">
                    Connected Receivers
                  </h2>
                </div>
                <span className="text-xs text-zinc-500">
                  {approvedReceivers.length} {approvedReceivers.length === 1 ? 'device' : 'devices'}
                </span>
              </div>

              {approvedReceivers.length === 0 ? (
                <div className="glass-panel rounded-2xl px-6 py-12 text-center space-y-3">
                  <p className="text-sm text-zinc-300">No receiver devices connected yet.</p>
                  <p className="text-xs text-zinc-500 max-w-md mx-auto">
                    Scan the QR code from a smartphone, enter the 6-digit pairing code, or open a second tab with Receiver Mode to test multi-device sync locally.
                  </p>
                  <button
                    type="button"
                    onClick={() => setActiveTab('pair')}
                    className="min-h-[40px] px-4 py-2 rounded-lg border border-white/15 text-xs font-medium text-zinc-100 hover:bg-white/[0.06] inline-flex items-center gap-2 mt-1"
                  >
                    <QrCode className="w-3.5 h-3.5 text-lime-400" />
                    Open pairing options
                  </button>
                </div>
              ) : (
                <div className="glass-panel rounded-2xl divide-y divide-white/[0.06]">
                  {approvedReceivers.map((rec) => {
                    const isConn = rec.telemetry.connectionState === 'connected';
                    return (
                      <div key={rec.receiverId} className="p-5 space-y-4">
                        <div className="flex flex-wrap items-start justify-between gap-4">
                          <div className="space-y-1 min-w-0">
                            <div className="flex items-center gap-2 flex-wrap">
                              <span className="text-sm font-medium text-zinc-100">
                                {rec.deviceName}
                              </span>
                              <span className="text-xs text-zinc-500">·</span>
                              <span className={`text-xs ${isConn ? 'text-lime-400' : 'text-amber-300'}`}>
                                {isConn ? 'Connected' : rec.telemetry.connectionState}
                              </span>
                            </div>
                            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs font-mono tabular-nums text-zinc-500">
                              <span>{rec.userAgentSummary}</span>
                              <span>·</span>
                              <span>RTT {rec.telemetry.rttMs !== null ? `${rec.telemetry.rttMs} ms` : '—'}</span>
                              <span>·</span>
                              <span>Jitter {rec.telemetry.jitterMs !== null ? `${rec.telemetry.jitterMs} ms` : '—'}</span>
                              <span>·</span>
                              <span>{rec.telemetry.bitrateKbps !== null ? `${rec.telemetry.bitrateKbps} kbps` : '—'}</span>
                              {rec.telemetry.candidateType && (
                                <>
                                  <span>·</span>
                                  <span>{rec.telemetry.candidateType}</span>
                                </>
                              )}
                              {rec.adaptiveMultiplier < 0.99 && (
                                <>
                                  <span>·</span>
                                  <span className="text-amber-300">
                                    ABR {Math.round(rec.adaptiveMultiplier * 100)}%
                                  </span>
                                </>
                              )}
                            </div>
                          </div>

                          <button
                            type="button"
                            onClick={() => kickReceiver(rec.receiverId)}
                            className="min-h-[38px] px-3 py-1.5 rounded-lg border border-white/10 text-xs text-zinc-300 hover:bg-red-500/15 hover:border-red-500/40 hover:text-red-200 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                            Disconnect
                          </button>
                        </div>

                        <div className="grid grid-cols-1 md:grid-cols-2 gap-5 pt-1">
                          <div className="space-y-1">
                            <div className="flex items-center justify-between text-xs">
                              <button
                                type="button"
                                onClick={() =>
                                  updateReceiverControl(rec.receiverId, { muted: !rec.muted })
                                }
                                className="inline-flex items-center gap-1.5 text-zinc-300 hover:text-zinc-50"
                              >
                                {rec.muted ? (
                                  <VolumeX className="w-3.5 h-3.5 text-zinc-500" />
                                ) : (
                                  <Volume2 className="w-3.5 h-3.5 text-lime-400" />
                                )}
                                {rec.muted ? 'Muted' : 'Device volume'}
                              </button>
                              <span className="font-mono tabular-nums text-zinc-400">
                                {rec.muted ? '0%' : `${Math.round(rec.volume * 100)}%`}
                              </span>
                            </div>
                            <input
                              type="range"
                              min={0}
                              max={1.5}
                              step={0.01}
                              value={rec.volume}
                              onChange={(e) =>
                                updateReceiverControl(rec.receiverId, {
                                  volume: Number(e.target.value),
                                })
                              }
                              aria-label={`${rec.deviceName} volume`}
                              className="soundlink-slider"
                            />
                          </div>

                          <div className="space-y-1">
                            <div className="flex items-center justify-between text-xs">
                              <span className="text-zinc-300">Sync delay offset</span>
                              <span className="font-mono tabular-nums text-zinc-400">
                                {rec.syncOffsetMs} ms
                              </span>
                            </div>
                            <input
                              type="range"
                              min={0}
                              max={500}
                              step={5}
                              value={rec.syncOffsetMs}
                              onChange={(e) =>
                                updateReceiverControl(rec.receiverId, {
                                  syncOffsetMs: Number(e.target.value),
                                })
                              }
                              aria-label={`${rec.deviceName} sync delay offset`}
                              className="soundlink-slider"
                            />
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          </div>
        )}

        {activeTab === 'pair' && (
          <div className="space-y-8">
            <div className="border-b border-white/[0.08] pb-5 space-y-1">
              <h1 className="font-display text-2xl font-semibold text-zinc-50 tracking-tight">
                Pair Receiver Devices
              </h1>
              <p className="text-sm text-zinc-400">
                Connect one or multiple smartphones simultaneously using QR codes or temporary 6-digit codes.
              </p>
            </div>

            <div className="glass-panel rounded-2xl p-6 sm:p-8">
              <QrCodePanel
                session={session}
                signalingState={signalingState}
                onRegenerate={regenerateCode}
                onOpenReceiverPreview={() => {
                  if (session) onOpenReceiverPreview(session.pairingCode, session.pairingToken);
                }}
              />
            </div>

            <section className="space-y-4">
              <h2 className="font-display text-lg font-semibold text-zinc-50">
                How to test with 1 laptop and 2 smartphones
              </h2>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-6 text-sm text-zinc-300 border-t border-white/[0.08] pt-5">
                <div className="space-y-1.5">
                  <p className="font-medium text-zinc-100">01. Open on both phones</p>
                  <p className="text-xs text-zinc-400 leading-relaxed">
                    Scan the QR code above on Phone A and Phone B (or open the direct link). Both phones should be on the same Wi-Fi network for lowest latency.
                  </p>
                </div>
                <div className="space-y-1.5">
                  <p className="font-medium text-zinc-100">02. Approve each receiver</p>
                  <p className="text-xs text-zinc-400 leading-relaxed">
                    Tap Request Audio Connection on each phone, then click Approve in the banner that appears here on the laptop.
                  </p>
                </div>
                <div className="space-y-1.5">
                  <p className="font-medium text-zinc-100">03. Stream and trim sync</p>
                  <p className="text-xs text-zinc-400 leading-relaxed">
                    Select Sync Pulse or System/Tab Audio and press Start Streaming. Tap Enable Audio on both phones and adjust either device’s Sync Delay slider if one phone plays ahead of the other.
                  </p>
                </div>
              </div>
            </section>
          </div>
        )}

        {activeTab === 'studio' && (
          <AudioStudioPanel
            settings={studioSettings}
            sampleRate={studioRef.current?.getSampleRate() ?? null}
            peakReductionDb={peakReductionDb}
            onChange={setStudioSettings}
          />
        )}

        {activeTab === 'hardware' && <HardwarePanel caps={caps} />}
      </main>

      <footer className="border-t border-white/[0.06] px-4 sm:px-8 py-5 text-xs text-zinc-500 flex flex-wrap items-center justify-between gap-3">
        <span>SoundLink · Free peer-to-peer WebRTC audio streaming</span>
        <span>Zero audio recording · HTTPS required for remote devices</span>
      </footer>
    </div>
  );
}
