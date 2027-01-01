import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Check,
  FileAudio,
  Mic,
  MonitorSpeaker,
  Play,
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
import { QrCodePanel } from './QrCodePanel';

type NavTab = 'stream' | 'audio';

interface ReceiverEntry extends ReceiverInfo {
  volume: number;
  muted: boolean;
  syncOffsetMs: number;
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
  const [activeTab, setActiveTab] = useState<NavTab>('stream');
  const [signalingState, setSignalingState] = useState<'connecting' | 'connected' | 'disconnected'>('connecting');
  const [session, setSession] = useState<HostSessionSnapshot | null>(null);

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
  const [activeSourceLabel, setActiveSourceLabel] = useState<string>('');
  const [streamError, setStreamError] = useState<string | null>(null);
  const [peakReductionDb, setPeakReductionDb] = useState(0);

  const [studioSettings, setStudioSettings] = useState<StudioEqSettings>(DEFAULT_STUDIO_SETTINGS);
  const [receivers, setReceivers] = useState<ReceiverEntry[]>([]);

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
  const keepaliveTimerRef = useRef<number | null>(null);
  const bootstrapPromiseRef = useRef<Promise<void> | null>(null);
  const unmountedRef = useRef(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  sessionRef.current = session;
  settingsRef.current = studioSettings;
  streamingRef.current = streaming;
  receiversRef.current = receivers;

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

  useEffect(() => {
    const engine = new AudioStudioEngine();
    engine.onSourceEnded = () => {
      setStreaming(false);
      setActiveSourceLabel('');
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

    fetch('/api/ice-config')
      .then((res) => res.json())
      .then((data: IceServerConfig) => {
        if (data?.iceServers?.length) iceConfigRef.current = data;
      })
      .catch(() => {});

    listAudioInputDevices()
      .then((list) => {
        setInputDevices(list);
        if (list[0]) setSelectedInputId(list[0].deviceId);
      })
      .catch(() => {});

    return () => {
      unmountedRef.current = true;
      if (reconnectTimerRef.current !== null) window.clearTimeout(reconnectTimerRef.current);
      if (keepaliveTimerRef.current !== null) window.clearInterval(keepaliveTimerRef.current);
      peersRef.current.forEach((p) => {
        p.dc?.close();
        p.pc.close();
      });
      peersRef.current.clear();
      wsRef.current?.close();
      wsRef.current = null;
      engine.dispose();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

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

  const sendStreamStatus = useCallback(
    (isStreaming: boolean, label: string) => {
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
    },
    [broadcastControlUpdate],
  );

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
        sender = pc.addTransceiver('audio', { direction: 'sendonly' }).sender;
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
              ? { ...r, telemetry: { ...r.telemetry, connectionState: state, iceConnectionState: pc.iceConnectionState } }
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
      };

      dc.onmessage = (ev) => {
        try {
          const msg = JSON.parse(String(ev.data)) as DataChannelMessage;
          if (msg.type === 'dc:pong') {
            const rtt = Math.max(0, Math.round((performance.now() - msg.sentAt) * 10) / 10);
            setReceivers((prev) =>
              prev.map((r) =>
                r.receiverId === receiverId
                  ? { ...r, telemetry: { ...r.telemetry, rttMs: r.telemetry.rttMs ?? rtt } }
                  : r,
              ),
            );
          } else if (msg.type === 'receiver:name') {
            setReceivers((prev) =>
              prev.map((r) =>
                r.receiverId === receiverId ? { ...r, deviceName: msg.deviceName.slice(0, 36) } : r,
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
                        bitrateKbps: msg.bitrateKbps ?? r.telemetry.bitrateKbps,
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

  const bootstrapSession = useCallback((): Promise<void> => {
    if (bootstrapPromiseRef.current) return bootstrapPromiseRef.current;

    const task = (async () => {
      try {
        const res = await fetch('/api/host/session', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            hostName: `${caps.osName} Studio`,
            clientOrigin: window.location.origin,
          }),
        });
        if (!res.ok) return;
        const data = (await res.json()) as {
          session?: HostSessionSnapshot;
          hostToken?: string;
        };
        if (unmountedRef.current || !data.session || !data.hostToken || sessionRef.current) return;
        hostTokenRef.current = data.hostToken;
        sessionRef.current = data.session;
        setSession(data.session);
        setReceivers([]);

        if (wsRef.current?.readyState === WebSocket.OPEN) {
          wsRef.current.send(
            JSON.stringify({
              type: 'host:bind',
              sessionId: data.session.sessionId,
              hostToken: data.hostToken,
              clientOrigin: window.location.origin,
            }),
          );
        }
      } catch {
        // WebSocket fallback will create the session when it connects
      } finally {
        bootstrapPromiseRef.current = null;
      }
    })();

    bootstrapPromiseRef.current = task;
    return task;
  }, [caps.osName]);

  const connectSignaling = useCallback(() => {
    if (unmountedRef.current) return;
    if (reconnectTimerRef.current !== null) {
      window.clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
    if (keepaliveTimerRef.current !== null) {
      window.clearInterval(keepaliveTimerRef.current);
      keepaliveTimerRef.current = null;
    }
    if (wsRef.current) {
      const old = wsRef.current;
      old.onclose = null;
      old.onmessage = null;
      old.onerror = null;
      try {
        old.close();
      } catch {
        // ignore
      }
      wsRef.current = null;
    }

    setSignalingState('connecting');
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(`${proto}//${window.location.host}/ws`);
    wsRef.current = ws;

    const openTimeout = window.setTimeout(() => {
      if (ws.readyState === WebSocket.CONNECTING && wsRef.current === ws) {
        try {
          ws.close();
        } catch {
          // ignore
        }
      }
    }, 5000);

    ws.onopen = async () => {
      window.clearTimeout(openTimeout);
      if (wsRef.current !== ws || unmountedRef.current) return;
      setSignalingState('connected');

      if (!sessionRef.current && bootstrapPromiseRef.current) {
        await bootstrapPromiseRef.current;
      }
      if (wsRef.current !== ws || ws.readyState !== WebSocket.OPEN || unmountedRef.current) return;

      if (sessionRef.current && hostTokenRef.current) {
        ws.send(
          JSON.stringify({
            type: 'host:bind',
            sessionId: sessionRef.current.sessionId,
            hostToken: hostTokenRef.current,
            clientOrigin: window.location.origin,
          }),
        );
      } else {
        ws.send(
          JSON.stringify({
            type: 'host:create',
            hostName: `${caps.osName} Studio`,
            clientOrigin: window.location.origin,
          }),
        );
      }

      keepaliveTimerRef.current = window.setInterval(() => {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'sync:ping', clientSentAt: Date.now() }));
        }
      }, 25_000);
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
          sessionRef.current = msg.session;
          setSession(msg.session);
          setReceivers([]);
          break;
        case 'host:bound':
          sessionRef.current = msg.session;
          setSession(msg.session);
          break;
        case 'host:regenerated':
          sessionRef.current = msg.session;
          setSession(msg.session);
          break;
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
                ? { ...r, approved: true, telemetry: { ...r.telemetry, connectionState: 'connecting' } }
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
          if (msg.code === 'SESSION_EXPIRED') {
            hostTokenRef.current = '';
            sessionRef.current = null;
            if (ws.readyState === WebSocket.OPEN) {
              ws.send(
                JSON.stringify({
                  type: 'host:create',
                  hostName: `${caps.osName} Studio`,
                  clientOrigin: window.location.origin,
                }),
              );
            }
          } else {
            setStreamError(msg.message);
          }
          break;
      }
    };

    ws.onerror = () => {
      // onclose will handle automatic retry cleanly
    };

    ws.onclose = () => {
      window.clearTimeout(openTimeout);
      if (keepaliveTimerRef.current !== null) {
        window.clearInterval(keepaliveTimerRef.current);
        keepaliveTimerRef.current = null;
      }
      if (unmountedRef.current || wsRef.current !== ws) return;
      setSignalingState('disconnected');
      reconnectTimerRef.current = window.setTimeout(() => connectSignaling(), 1500);
    };
  }, [caps.osName, cleanupPeer, establishPeerForReceiver]);

  useEffect(() => {
    unmountedRef.current = false;
    void bootstrapSession();
    connectSignaling();
  }, [bootstrapSession, connectSignaling]);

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
                ? { ...r, adaptiveMultiplier: nextMult, telemetry: { ...r.telemetry, ...partial } }
                : r,
            ),
          );
        } catch {
          // ignore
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

      try {
        let outStream: MediaStream;
        if (source === 'system') {
          outStream = await engine.startSystemOrTabCapture('system');
        } else if (source === 'tab') {
          outStream = await engine.startSystemOrTabCapture('tab');
        } else if (source === 'input') {
          const chosen = inputDevices.find((d) => d.deviceId === selectedInputId);
          outStream = await engine.startAudioInput(selectedInputId || undefined, chosen?.label);
          listAudioInputDevices().then(setInputDevices).catch(() => {});
        } else if (source === 'file') {
          if (!selectedFile) {
            fileInputRef.current?.click();
            return;
          }
          outStream = await engine.startLocalFile(selectedFile);
        } else {
          outStream = await engine.startTestTone();
        }

        await pushTrackToAllPeers(outStream.getAudioTracks()[0] ?? null);
        const label = engine.getSourceInfo()?.label ?? 'Live Audio';
        setStreaming(true);
        setActiveSourceLabel(label);
        sendStreamStatus(true, label);
      } catch (err) {
        setStreamError(err instanceof Error ? err.message : 'Could not start audio.');
      }
    },
    [inputDevices, pushTrackToAllPeers, selectedFile, selectedInputId, selectedSource, sendStreamStatus],
  );

  const stopStreaming = useCallback(async () => {
    studioRef.current?.stopCurrentSource();
    await pushTrackToAllPeers(null);
    setStreaming(false);
    setActiveSourceLabel('');
    sendStreamStatus(false, 'None');
  }, [pushTrackToAllPeers, sendStreamStatus]);

  const regenerateCode = useCallback(() => {
    const currentSession = sessionRef.current;
    const currentToken = hostTokenRef.current;
    if (!currentSession || !currentToken) {
      void bootstrapSession();
      connectSignaling();
      return;
    }

    fetch('/api/host/regenerate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sessionId: currentSession.sessionId,
        hostToken: currentToken,
        clientOrigin: window.location.origin,
      }),
    })
      .then(async (res) => {
        if (res.status === 401) {
          hostTokenRef.current = '';
          sessionRef.current = null;
          await bootstrapSession();
          return;
        }
        if (!res.ok) throw new Error('HTTP regenerate failed');
        const data = (await res.json()) as { session?: HostSessionSnapshot };
        if (data.session && !unmountedRef.current) {
          sessionRef.current = data.session;
          setSession(data.session);
        }
      })
      .catch(() => {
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
      });
  }, [bootstrapSession, connectSignaling]);

  const handleRetryConnection = useCallback(() => {
    if (!sessionRef.current) {
      void bootstrapSession();
    }
    connectSignaling();
  }, [bootstrapSession, connectSignaling]);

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
    try {
      const outStream = await studioRef.current!.startLocalFile(file);
      await pushTrackToAllPeers(outStream.getAudioTracks()[0] ?? null);
      setStreaming(true);
      setActiveSourceLabel(file.name);
      sendStreamStatus(true, file.name);
      setStreamError(null);
    } catch (err) {
      setStreamError(err instanceof Error ? err.message : 'Unable to play file.');
    }
  };

  const pendingReceivers = receivers.filter((r) => !r.approved);
  const approvedReceivers = receivers.filter((r) => r.approved);

  const sourceOptions: { id: AudioSourceKind; label: string; icon: typeof MonitorSpeaker }[] = [
    { id: 'system', label: 'Computer Audio', icon: MonitorSpeaker },
    { id: 'tab', label: 'Browser Tab', icon: Radio },
    { id: 'file', label: 'Audio File', icon: FileAudio },
    { id: 'input', label: 'Mic / Cable', icon: Mic },
    { id: 'tone', label: 'Test Sound', icon: Waves },
  ];

  return (
    <div className="min-h-screen bg-[#09090B] text-zinc-100 flex flex-col">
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

      {/* Calm, simple 3-zone header */}
      <header className="sticky top-0 z-30 h-16 px-4 sm:px-8 flex items-center justify-between gap-6 border-b border-white/[0.08] bg-[#09090B]/85 backdrop-blur-md">
        <span className="font-display font-semibold text-lg tracking-tight text-zinc-50 whitespace-nowrap shrink-0">
          SoundLink
        </span>

        <nav className="flex items-center gap-6 text-sm font-medium">
          <button
            type="button"
            onClick={() => setActiveTab('stream')}
            className={`py-1 whitespace-nowrap shrink-0 border-b transition-colors ${
              activeTab === 'stream'
                ? 'text-zinc-50 border-lime-400'
                : 'text-zinc-400 border-transparent hover:text-zinc-100'
            }`}
          >
            Stream
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('audio')}
            className={`py-1 whitespace-nowrap shrink-0 border-b transition-colors ${
              activeTab === 'audio'
                ? 'text-zinc-50 border-lime-400'
                : 'text-zinc-400 border-transparent hover:text-zinc-100'
            }`}
          >
            Audio
          </button>
          <button
            type="button"
            onClick={() => onOpenReceiverPreview('', '')}
            className="py-1 whitespace-nowrap shrink-0 border-b border-transparent text-zinc-400 hover:text-lime-300 transition-colors"
          >
            Scan QR
          </button>
        </nav>

        <div className="flex items-center shrink-0">
          {streaming ? (
            <button
              type="button"
              onClick={() => void stopStreaming()}
              className="min-h-[40px] px-4 py-2 rounded-lg bg-zinc-100 text-zinc-950 text-xs sm:text-sm font-semibold hover:bg-white transition-colors inline-flex items-center gap-2 whitespace-nowrap shrink-0"
            >
              <Square className="w-3.5 h-3.5 fill-current" />
              Stop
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

      <main className="flex-1 w-full max-w-6xl mx-auto px-4 sm:px-8 py-6 space-y-6">
        {/* Incoming phone approval prompt */}
        {pendingReceivers.length > 0 && (
          <section className="rounded-2xl border border-lime-400/40 bg-lime-400/[0.08] p-4 space-y-2">
            {pendingReceivers.map((req) => (
              <div
                key={req.receiverId}
                className="flex flex-wrap items-center justify-between gap-3"
              >
                <p className="text-sm text-zinc-100">
                  <strong className="font-semibold">{req.deviceName}</strong> wants to connect
                </p>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => declineReceiver(req.receiverId)}
                    className="min-h-[38px] px-3.5 py-1.5 rounded-lg border border-white/15 text-xs font-medium text-zinc-200 hover:bg-white/[0.08] inline-flex items-center gap-1"
                  >
                    <X className="w-3.5 h-3.5" />
                    Decline
                  </button>
                  <button
                    type="button"
                    onClick={() => approveReceiver(req.receiverId)}
                    className="min-h-[38px] px-4 py-1.5 rounded-lg bg-lime-400 text-zinc-950 text-xs font-semibold hover:bg-lime-300 inline-flex items-center gap-1"
                  >
                    <Check className="w-3.5 h-3.5" />
                    Allow
                  </button>
                </div>
              </div>
            ))}
          </section>
        )}

        {activeTab === 'stream' && (
          <div className="space-y-6">
            {/* Side-by-side above the fold: Sound + QR Code immediately visible */}
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
              {/* Step 1: Sound */}
              <section className="lg:col-span-7 glass-panel rounded-2xl p-5 sm:p-6 flex flex-col justify-between gap-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h1 className="font-display text-lg sm:text-xl font-semibold text-zinc-50">
                      1. Choose sound
                    </h1>
                    <p className="text-xs text-zinc-400 mt-0.5">
                      {streaming
                        ? `Playing: ${activeSourceLabel}`
                        : 'Pick a source and press Start Streaming.'}
                    </p>
                  </div>
                  <span className={`text-xs font-medium ${streaming ? 'text-lime-400' : 'text-zinc-500'}`}>
                    {streaming ? 'Live' : 'Ready'}
                  </span>
                </div>

                <div className="flex flex-wrap gap-2">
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
                        className={`min-h-[38px] px-3 py-1.5 rounded-xl border text-xs font-medium inline-flex items-center gap-1.5 transition-colors whitespace-nowrap ${
                          active
                            ? 'bg-lime-400/12 border-lime-400/50 text-zinc-50'
                            : 'bg-white/[0.02] border-white/[0.08] text-zinc-300 hover:bg-white/[0.06]'
                        }`}
                      >
                        <Icon className={`w-3.5 h-3.5 ${active ? 'text-lime-400' : 'text-zinc-400'}`} />
                        {opt.label}
                      </button>
                    );
                  })}
                </div>

                {selectedSource === 'input' && (
                  <select
                    aria-label="Audio input device"
                    value={selectedInputId}
                    onChange={(e) => setSelectedInputId(e.target.value)}
                    className="h-9 rounded-lg bg-[#141418] border border-white/12 px-3 text-xs text-zinc-100 w-full sm:w-auto"
                  >
                    {inputDevices.length === 0 ? (
                      <option value="">Default microphone / input</option>
                    ) : (
                      inputDevices.map((dev, idx) => (
                        <option key={dev.deviceId || idx} value={dev.deviceId}>
                          {dev.label || `Audio Input ${idx + 1}`}
                        </option>
                      ))
                    )}
                  </select>
                )}

                {streamError && (
                  <div className="p-3 rounded-xl bg-red-500/10 border border-red-500/30 text-xs text-red-200">
                    {streamError}
                  </div>
                )}

                <AudioVisualizer
                  analyser={studioRef.current?.getAnalyser() ?? null}
                  active={streaming}
                  height={96}
                  barCount={44}
                  idleLabel="Waves appear when streaming starts"
                />

                <div className="flex items-center gap-3 border-t border-white/[0.06] pt-3">
                  <button
                    type="button"
                    onClick={() =>
                      setStudioSettings((s) => ({ ...s, masterMuted: !s.masterMuted }))
                    }
                    className="min-h-[34px] inline-flex items-center gap-1.5 text-xs font-medium text-zinc-300 shrink-0"
                  >
                    {studioSettings.masterMuted ? (
                      <VolumeX className="w-4 h-4 text-zinc-500" />
                    ) : (
                      <Volume2 className="w-4 h-4 text-lime-400" />
                    )}
                    Volume
                  </button>
                  <input
                    type="range"
                    min={0}
                    max={1.5}
                    step={0.01}
                    value={studioSettings.masterVolume}
                    onChange={(e) =>
                      setStudioSettings((s) => ({ ...s, masterVolume: Number(e.target.value) }))
                    }
                    aria-label="Master volume"
                    className="soundlink-slider flex-1"
                  />
                  <span className="font-mono tabular-nums text-xs text-zinc-300 w-10 text-right shrink-0">
                    {studioSettings.masterMuted
                      ? '0%'
                      : `${Math.round(studioSettings.masterVolume * 100)}%`}
                  </span>
                </div>
              </section>

              {/* Step 2: Connect phone (ALWAYS visible above the fold!) */}
              <section className="lg:col-span-5 glass-panel rounded-2xl p-5 sm:p-6 flex flex-col justify-between gap-4">
                <div>
                  <h2 className="font-display text-lg sm:text-xl font-semibold text-zinc-50">
                    2. Connect phone
                  </h2>
                  <p className="text-xs text-zinc-400 mt-0.5">
                    Scan QR or type the 6-digit code on your phone.
                  </p>
                </div>

                <QrCodePanel
                  session={session}
                  signalingState={signalingState}
                  onRegenerate={regenerateCode}
                  onRetry={handleRetryConnection}
                />
              </section>
            </div>

            {/* Step 3: Connected devices */}
            <section className="glass-panel rounded-2xl p-6 space-y-4">
              <div className="flex items-center justify-between">
                <h2 className="font-display text-xl font-semibold text-zinc-50">
                  3. Connected devices
                </h2>
                <span className="text-xs text-zinc-500 font-mono tabular-nums">
                  {approvedReceivers.length} connected
                </span>
              </div>

              {approvedReceivers.length === 0 ? (
                <p className="py-6 text-center text-sm text-zinc-500">
                  No phones connected yet. Scan the QR code above to add one or more devices.
                </p>
              ) : (
                <div className="divide-y divide-white/[0.06]">
                  {approvedReceivers.map((rec) => {
                    const isConn = rec.telemetry.connectionState === 'connected';
                    return (
                      <div key={rec.receiverId} className="py-4 first:pt-1 last:pb-1 space-y-3">
                        <div className="flex items-center justify-between gap-3">
                          <div className="flex items-center gap-2 min-w-0">
                            <span className="text-sm font-medium text-zinc-100 truncate">
                              {rec.deviceName}
                            </span>
                            <span className={`text-xs ${isConn ? 'text-lime-400' : 'text-amber-300'}`}>
                              {isConn ? 'Connected' : 'Connecting…'}
                            </span>
                            {isConn && rec.telemetry.rttMs !== null && (
                              <span className="text-xs font-mono tabular-nums text-zinc-500">
                                {rec.telemetry.rttMs} ms
                              </span>
                            )}
                          </div>
                          <button
                            type="button"
                            onClick={() => kickReceiver(rec.receiverId)}
                            className="min-h-[34px] px-2.5 py-1 rounded-lg border border-white/10 text-xs text-zinc-400 hover:text-red-200 hover:border-red-500/40 inline-flex items-center gap-1 shrink-0"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                            Remove
                          </button>
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                          <div className="flex items-center gap-3">
                            <button
                              type="button"
                              onClick={() =>
                                updateReceiverControl(rec.receiverId, { muted: !rec.muted })
                              }
                              className="text-xs text-zinc-400 hover:text-zinc-100 w-14 shrink-0 text-left inline-flex items-center gap-1"
                            >
                              {rec.muted ? (
                                <VolumeX className="w-3.5 h-3.5" />
                              ) : (
                                <Volume2 className="w-3.5 h-3.5 text-lime-400" />
                              )}
                              Vol
                            </button>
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
                              className="soundlink-slider flex-1"
                            />
                            <span className="font-mono tabular-nums text-xs text-zinc-400 w-10 text-right shrink-0">
                              {rec.muted ? '0%' : `${Math.round(rec.volume * 100)}%`}
                            </span>
                          </div>

                          <div className="flex items-center gap-3">
                            <span className="text-xs text-zinc-400 w-14 shrink-0">Timing</span>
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
                              aria-label={`${rec.deviceName} timing delay`}
                              className="soundlink-slider flex-1"
                            />
                            <span className="font-mono tabular-nums text-xs text-zinc-400 w-12 text-right shrink-0">
                              {rec.syncOffsetMs} ms
                            </span>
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

        {activeTab === 'audio' && (
          <AudioStudioPanel
            settings={studioSettings}
            sampleRate={studioRef.current?.getSampleRate() ?? null}
            peakReductionDb={peakReductionDb}
            onChange={setStudioSettings}
          />
        )}
      </main>
    </div>
  );
}
