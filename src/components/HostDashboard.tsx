import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Check,
  Copy,
  FileAudio,
  Mic,
  MonitorSpeaker,
  Play,
  Radio,
  RefreshCw,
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
import type { Database } from 'firebase/database';
import {
  DEFAULT_STUDIO_SETTINGS,
  type AudioSourceKind,
  type DataChannelMessage,
  type HostSessionSnapshot,
  type PeerTelemetry,
  type ReceiverInfo,
  type StudioEqSettings,
} from '../types/protocol';
import { mapFirebaseError } from '../signaling/firebaseClient';
import {
  closeHostRoom,
  createHostRoom,
  sendHostSignalToReceiver,
  setReceiverStatus,
  subscribeConnectionState,
  subscribeHostRoom,
  subscribeReceiverSignalsForHost,
  updateHostStreamStatus,
} from '../signaling/firebaseSignaling';
import { getClientIceConfig } from '../signaling/iceConfig';
import { AudioStudioPanel } from './AudioStudioPanel';
import { AudioVisualizer } from './AudioVisualizer';
import { QrCodePanel } from './QrCodePanel';
import { WiredBtHelpPanel } from './WiredBtHelpPanel';

type NavTab = 'stream' | 'audio' | 'help';
type ConnectTab = 'code' | 'qr';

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
  pendingCandidates: RTCIceCandidateInit[];
  unsubSignals?: () => void;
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
  onSwitchToReceiver: () => void;
}

export function HostDashboard({ onSwitchToReceiver }: HostDashboardProps) {
  const [caps] = useState(() => detectDeviceCapabilities());
  const [activeTab, setActiveTab] = useState<NavTab>('stream');
  const [connectTab, setConnectTab] = useState<ConnectTab>('code');
  const [signalingState, setSignalingState] = useState<'connecting' | 'connected' | 'disconnected'>('connecting');
  const [signalingError, setSignalingError] = useState<string | null>(null);
  const [session, setSession] = useState<HostSessionSnapshot | null>(null);
  const [copiedCode, setCopiedCode] = useState(false);
  const [codeElapsedMs, setCodeElapsedMs] = useState(0);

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
  const [autoApprove, setAutoApprove] = useState(true);

  const studioRef = useRef<AudioStudioEngine | null>(null);
  const dbRef = useRef<Database | null>(null);
  const sessionRef = useRef<HostSessionSnapshot | null>(null);
  const peersRef = useRef<Map<string, PeerRuntime>>(new Map());
  const iceConfigRef = useRef(() => getClientIceConfig());
  const activeIceRef = useRef(iceConfigRef.current());
  const settingsRef = useRef<StudioEqSettings>(DEFAULT_STUDIO_SETTINGS);
  const streamingRef = useRef(false);
  const receiversRef = useRef<ReceiverEntry[]>([]);
  const autoApproveRef = useRef(true);
  const autoApprovingRef = useRef<Set<string>>(new Set());
  const approveReceiverRef = useRef<(receiverId: string) => Promise<void>>(async () => {});
  const unsubRoomRef = useRef<(() => void) | null>(null);
  const unsubConnRef = useRef<(() => void) | null>(null);
  const bootstrapPromiseRef = useRef<Promise<void> | null>(null);
  const unmountedRef = useRef(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  sessionRef.current = session;
  settingsRef.current = studioSettings;
  streamingRef.current = streaming;
  receiversRef.current = receivers;
  autoApproveRef.current = autoApprove;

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
      if (dbRef.current && sessionRef.current) {
        void updateHostStreamStatus(dbRef.current, sessionRef.current.pairingCode, false, 'None').catch(
          () => {},
        );
      }
      peersRef.current.forEach((runtime) => {
        if (runtime.sender) {
          void runtime.sender.replaceTrack(null).catch(() => {});
        }
      });
      broadcastControlUpdate({ streaming: false });
    };
    studioRef.current = engine;

    const handleBeforeUnload = () => {
      if (dbRef.current && sessionRef.current) {
        void closeHostRoom(dbRef.current, sessionRef.current.pairingCode);
      }
    };
    window.addEventListener('beforeunload', handleBeforeUnload);

    listAudioInputDevices()
      .then((list) => {
        setInputDevices(list);
        if (list[0]) setSelectedInputId(list[0].deviceId);
      })
      .catch(() => {});

    return () => {
      unmountedRef.current = true;
      window.removeEventListener('beforeunload', handleBeforeUnload);
      unsubRoomRef.current?.();
      unsubRoomRef.current = null;
      unsubConnRef.current?.();
      unsubConnRef.current = null;
      if (dbRef.current && sessionRef.current) {
        void closeHostRoom(dbRef.current, sessionRef.current.pairingCode);
      }
      peersRef.current.forEach((p) => {
        p.unsubSignals?.();
        p.dc?.close();
        p.pc.close();
      });
      peersRef.current.clear();
      engine.dispose();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    setCodeElapsedMs(0);
    if (!session) return;
    const startedAt = performance.now();
    const timer = window.setInterval(() => {
      setCodeElapsedMs(performance.now() - startedAt);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [session?.sessionId, session?.pairingToken, session?.pairingCode]);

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

  const sendHostSignal = useCallback(
    async (
      targetId: string,
      payload: {
        kind: 'offer' | 'answer' | 'ice-candidate';
        sdp?: RTCSessionDescriptionInit | null;
        candidate?: RTCIceCandidateInit;
      },
    ) => {
      const db = dbRef.current;
      const s = sessionRef.current;
      if (!db || !s) return;
      try {
        await sendHostSignalToReceiver(db, s.pairingCode, targetId, payload);
      } catch (err) {
        setSignalingError(mapFirebaseError(err, 'connection-lost').message);
      }
    },
    [],
  );

  const sendStreamStatus = useCallback(
    (isStreaming: boolean, label: string) => {
      if (dbRef.current && sessionRef.current) {
        void updateHostStreamStatus(
          dbRef.current,
          sessionRef.current.pairingCode,
          isStreaming,
          label,
        ).catch((err) => {
          setSignalingError(mapFirebaseError(err, 'connection-lost').message);
        });
      }
      broadcastControlUpdate({ streaming: isStreaming });
    },
    [broadcastControlUpdate],
  );

  const cleanupPeer = useCallback((receiverId: string) => {
    const runtime = peersRef.current.get(receiverId);
    if (runtime) {
      runtime.unsubSignals?.();
      runtime.dc?.close();
      runtime.pc.close();
      peersRef.current.delete(receiverId);
    }
  }, []);

  const createOfferForPeer = useCallback(
    async (receiverId: string, runtime: PeerRuntime, iceRestart = false) => {
      const offer = await runtime.pc.createOffer({ iceRestart });
      const tunedSdp = offer.sdp
        ? tuneOpusSdp(offer.sdp, settingsRef.current.qualityMode)
        : offer.sdp;
      await runtime.pc.setLocalDescription({ type: offer.type, sdp: tunedSdp });
      await sendHostSignal(receiverId, { kind: 'offer', sdp: runtime.pc.localDescription });
    },
    [sendHostSignal],
  );

  const establishPeerForReceiver = useCallback(
    async (receiverId: string) => {
      cleanupPeer(receiverId);

      const pc = new RTCPeerConnection({ iceServers: activeIceRef.current.iceServers });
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
        pendingCandidates: [],
      };
      peersRef.current.set(receiverId, runtime);

      pc.onicecandidate = (event) => {
        if (event.candidate) {
          void sendHostSignal(receiverId, {
            kind: 'ice-candidate',
            candidate: event.candidate.toJSON(),
          });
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

      const db = dbRef.current;
      const s = sessionRef.current;
      if (db && s) {
        runtime.unsubSignals = subscribeReceiverSignalsForHost(db, s.pairingCode, receiverId, {
          onAnswer: (sdp) => {
            void (async () => {
              try {
                await runtime.pc.setRemoteDescription(sdp);
                const queued = runtime.pendingCandidates.splice(0, runtime.pendingCandidates.length);
                for (const cand of queued) {
                  try {
                    await runtime.pc.addIceCandidate(cand);
                  } catch {
                    // ignore stale candidate
                  }
                }
              } catch {
                // ignore duplicate/out-of-order answer
              }
            })();
          },
          onIceCandidate: (candidate) => {
            if (runtime.pc.remoteDescription) {
              void runtime.pc.addIceCandidate(candidate).catch(() => {});
            } else {
              runtime.pendingCandidates.push(candidate);
            }
          },
        });
      }

      await createOfferForPeer(receiverId, runtime, false);
    },
    [cleanupPeer, createOfferForPeer, sendHostSignal],
  );

  const bootstrapSession = useCallback((): Promise<void> => {
    if (bootstrapPromiseRef.current) return bootstrapPromiseRef.current;

    const task = (async () => {
      setSignalingState('connecting');
      setSignalingError(null);

      unsubRoomRef.current?.();
      unsubRoomRef.current = null;
      unsubConnRef.current?.();
      unsubConnRef.current = null;

      peersRef.current.forEach((p) => {
        p.unsubSignals?.();
        p.dc?.close();
        p.pc.close();
      });
      peersRef.current.clear();
      autoApprovingRef.current.clear();

      if (dbRef.current && sessionRef.current) {
        void closeHostRoom(dbRef.current, sessionRef.current.pairingCode);
      }

      try {
        const room = await createHostRoom(`${caps.osName} Studio`, window.location.origin);
        if (unmountedRef.current) {
          void closeHostRoom(room.db, room.code);
          return;
        }

        dbRef.current = room.db;
        sessionRef.current = room.snapshot;
        setSession(room.snapshot);
        setReceivers([]);
        setSignalingState('connected');
        setSignalingError(null);

        unsubConnRef.current = subscribeConnectionState(room.db, (connected) => {
          if (unmountedRef.current) return;
          setSignalingState(connected ? 'connected' : 'disconnected');
          if (!connected) {
            setSignalingError('Connection lost — auto-reconnecting to Firebase…');
          } else {
            setSignalingError(null);
          }
        });

        unsubRoomRef.current = subscribeHostRoom(room.db, room.code, {
          onReceiversSnapshot: (incoming) => {
            if (unmountedRef.current) return;
            const incomingIds = new Set(incoming.map((r) => r.receiverId));
            // Cleanup peers that left
            for (const existingId of Array.from(peersRef.current.keys())) {
              if (!incomingIds.has(existingId)) {
                cleanupPeer(existingId);
              }
            }
            for (const trackedId of Array.from(autoApprovingRef.current)) {
              if (!incomingIds.has(trackedId)) {
                autoApprovingRef.current.delete(trackedId);
              }
            }
            setReceivers((prev) => {
              const prevMap = new Map(prev.map((r) => [r.receiverId, r]));
              return incoming.map((info) => {
                const existing = prevMap.get(info.receiverId);
                if (existing) {
                  return { ...existing, ...info };
                }
                return {
                  ...info,
                  volume: 1,
                  muted: false,
                  syncOffsetMs: 0,
                  telemetry: { ...DEFAULT_TELEMETRY },
                  adaptiveMultiplier: 1,
                  clockOffsetMs: null,
                };
              });
            });
            if (autoApproveRef.current) {
              for (const info of incoming) {
                if (!info.approved && !autoApprovingRef.current.has(info.receiverId)) {
                  autoApprovingRef.current.add(info.receiverId);
                  void approveReceiverRef.current(info.receiverId);
                }
              }
            }
          },
          onError: (err) => {
            if (unmountedRef.current) return;
            setSignalingState('disconnected');
            setSignalingError(err.message);
          },
        });
      } catch (err) {
        if (!unmountedRef.current) {
          const mapped = mapFirebaseError(err, 'code-generation-failed');
          setSession(null);
          sessionRef.current = null;
          setSignalingState('disconnected');
          setSignalingError(mapped.message);
        }
      } finally {
        bootstrapPromiseRef.current = null;
      }
    })();

    bootstrapPromiseRef.current = task;
    return task;
  }, [caps.osName, cleanupPeer]);

  useEffect(() => {
    unmountedRef.current = false;
    void bootstrapSession();
  }, [bootstrapSession]);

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
    void bootstrapSession();
  }, [bootstrapSession]);

  const handleRetryConnection = useCallback(() => {
    void bootstrapSession();
  }, [bootstrapSession]);

  const approveReceiver = useCallback(
    async (receiverId: string) => {
      const db = dbRef.current;
      const s = sessionRef.current;
      if (!db || !s) return;
      autoApprovingRef.current.add(receiverId);
      try {
        await setReceiverStatus(db, s.pairingCode, receiverId, 'approved');
      } catch (err) {
        autoApprovingRef.current.delete(receiverId);
        const msg = mapFirebaseError(err, 'permission-denied').message;
        setSignalingError(msg);
        setStreamError(msg);
        return;
      }
      setReceivers((prev) =>
        prev.map((r) =>
          r.receiverId === receiverId
            ? { ...r, approved: true, telemetry: { ...r.telemetry, connectionState: 'connecting' } }
            : r,
        ),
      );
      await establishPeerForReceiver(receiverId);
    },
    [establishPeerForReceiver],
  );
  approveReceiverRef.current = approveReceiver;

  const declineReceiver = useCallback((receiverId: string) => {
    if (dbRef.current && sessionRef.current) {
      void setReceiverStatus(dbRef.current, sessionRef.current.pairingCode, receiverId, 'declined').catch(
        () => {},
      );
    }
    setReceivers((prev) => prev.filter((r) => r.receiverId !== receiverId));
  }, []);

  const kickReceiver = useCallback(
    (receiverId: string) => {
      if (dbRef.current && sessionRef.current) {
        void setReceiverStatus(dbRef.current, sessionRef.current.pairingCode, receiverId, 'kicked').catch(
          () => {},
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

  const sourceOptions: {
    id: AudioSourceKind;
    label: string;
    subtitle: string;
    color: string;
    icon: typeof MonitorSpeaker;
  }[] = [
    { id: 'system', label: 'Computer Audio', subtitle: 'Full sound', color: '#26D052', icon: MonitorSpeaker },
    { id: 'tab', label: 'Browser Tab', subtitle: 'One tab', color: '#8C6BFF', icon: Radio },
    { id: 'file', label: 'Audio File', subtitle: 'MP3 / MP4', color: '#FF4F87', icon: FileAudio },
    { id: 'input', label: 'Mic / Cable', subtitle: 'Live input', color: '#FFE48C', icon: Mic },
    { id: 'tone', label: 'Test Sound', subtitle: 'Sync tone', color: '#B6E623', icon: Waves },
  ];

  const deviceTileColors = ['#26D052', '#8C6BFF', '#FF4F87', '#FFD426', '#B6E623', '#FFE48C'];

  return (
    <div className="min-h-screen nb-backdrop text-[#111111] flex flex-col">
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

      {/* Crisp 3-zone Neo-Brutalist top bar */}
      <header className="sticky top-0 z-30 h-16 px-3 sm:px-8 flex items-center justify-between gap-2 sm:gap-6 border-b-[2.5px] border-[#111111] bg-[#FAF9F5]">
        <span className="font-display font-extrabold text-lg sm:text-xl tracking-tight text-[#111111] whitespace-nowrap shrink-0">
          SoundLink
        </span>

        <nav className="flex items-center gap-3.5 sm:gap-6 text-xs sm:text-sm font-bold">
          <button
            type="button"
            onClick={() => setActiveTab('stream')}
            className={`py-1 whitespace-nowrap shrink-0 border-b-[3px] transition-colors ${
              activeTab === 'stream'
                ? 'text-[#111111] border-[#111111]'
                : 'text-[#111111]/55 border-transparent hover:text-[#111111]'
            }`}
          >
            Stream
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('audio')}
            className={`py-1 whitespace-nowrap shrink-0 border-b-[3px] transition-colors ${
              activeTab === 'audio'
                ? 'text-[#111111] border-[#111111]'
                : 'text-[#111111]/55 border-transparent hover:text-[#111111]'
            }`}
          >
            Audio
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('help')}
            className={`py-1 whitespace-nowrap shrink-0 border-b-[3px] transition-colors ${
              activeTab === 'help'
                ? 'text-[#111111] border-[#111111]'
                : 'text-[#111111]/55 border-transparent hover:text-[#111111]'
            }`}
          >
            <span className="sm:hidden">BT/USB</span>
            <span className="hidden sm:inline">Wired &amp; BT</span>
          </button>
        </nav>

        <div className="flex items-center shrink-0">
          {streaming ? (
            <button
              type="button"
              onClick={() => void stopStreaming()}
              className="nb-btn min-h-[38px] px-3 sm:px-4 py-1.5 sm:py-2 bg-[#FF4F87] text-[#111111] text-xs sm:text-sm font-bold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <Square className="w-3.5 h-3.5 fill-current" />
              Stop
            </button>
          ) : (
            <button
              type="button"
              onClick={() => void startStreaming()}
              className="nb-btn min-h-[38px] px-3 sm:px-4 py-1.5 sm:py-2 bg-[#FFD426] text-[#111111] text-xs sm:text-sm font-bold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <Play className="w-3.5 h-3.5 fill-current" />
              <span className="sm:hidden">Start</span>
              <span className="hidden sm:inline">Start Streaming</span>
            </button>
          )}
        </div>
      </header>

      <main className="flex-1 w-full max-w-6xl mx-auto px-4 sm:px-8 py-6 sm:py-8 space-y-7">
        {/* Clear one-tap role switch for users opening bare URL on a phone */}
        <div
          className={`nb-card bg-[#FFD426] p-4 flex flex-wrap items-center justify-between gap-3 ${
            caps.isMobile ? '' : 'hidden'
          }`}
        >
          <div className="space-y-0.5">
            <p className="font-display text-sm font-extrabold text-[#111111]">
              Want to listen on this phone?
            </p>
            <p className="text-xs font-medium text-[#111111]/80">
              Switch to Receiver mode to type your laptop’s 6-digit code.
            </p>
          </div>
          <button
            type="button"
            onClick={onSwitchToReceiver}
            className="nb-btn min-h-[40px] px-4 py-2 bg-white text-[#111111] text-xs font-extrabold shrink-0"
          >
            Enter 6-Digit Code
          </button>
        </div>

        {/* Bold stacked neo-brutalist headline matching reference */}
        {activeTab === 'stream' && (
          <div className="flex flex-wrap items-end justify-between gap-4">
            <h1 className="font-display font-extrabold text-4xl sm:text-5xl leading-[0.98] tracking-[-0.03em] text-[#111111]">
              Play loud.
              <br />
              Stream anywhere.
            </h1>
            <div className="flex flex-wrap items-center gap-3">
              <p className="text-sm font-bold text-[#111111]/70">
                {streaming
                  ? `Live · ${activeSourceLabel}`
                  : 'Pick a sound and enter the 6-digit code on your phone'}
              </p>
              {!caps.isMobile && (
                <button
                  type="button"
                  onClick={onSwitchToReceiver}
                  className="nb-btn min-h-[34px] px-3 py-1 bg-white text-[#111111] text-xs font-bold whitespace-nowrap"
                >
                  Join as receiver
                </button>
              )}
            </div>
          </div>
        )}

        {/* Incoming phone approval prompt (pinned below header so it's never missed) */}
        {pendingReceivers.length > 0 && (
          <section className="sticky top-16 z-20 nb-card bg-[#FFE48C] p-4 space-y-2">
            {pendingReceivers.map((req) => (
              <div
                key={req.receiverId}
                className="flex flex-wrap items-center justify-between gap-3"
              >
                <p className="text-sm font-bold text-[#111111]">
                  {req.deviceName} wants to connect
                </p>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => declineReceiver(req.receiverId)}
                    className="nb-btn min-h-[38px] px-3.5 py-1.5 bg-white text-[#111111] text-xs font-bold inline-flex items-center gap-1"
                  >
                    <X className="w-3.5 h-3.5" />
                    Decline
                  </button>
                  <button
                    type="button"
                    onClick={() => approveReceiver(req.receiverId)}
                    className="nb-btn min-h-[38px] px-4 py-1.5 bg-[#26D052] text-[#111111] text-xs font-bold inline-flex items-center gap-1"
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
          <div className="space-y-7">
            {/* Side-by-side folder-tab cards above the fold */}
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
              {/* Step 1: Choose sound */}
              <div className="lg:col-span-7 flex flex-col">
                <span className="nb-folder-tab bg-[#26D052]" aria-hidden="true" />
                <section className="nb-card p-5 sm:p-6 flex-1 flex flex-col justify-between gap-5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h2 className="font-display text-xl font-extrabold tracking-tight text-[#111111]">
                        1. Choose sound
                      </h2>
                      <p className="text-xs font-medium text-[#111111]/60 mt-0.5">
                        {streaming
                          ? `Streaming: ${activeSourceLabel}`
                          : 'Tap a card below and press Start Streaming.'}
                      </p>
                    </div>
                    <span
                      className={`text-xs font-bold ${
                        streaming ? 'text-[#178A35]' : 'text-[#111111]/50'
                      }`}
                    >
                      {streaming ? 'Live' : 'Ready'}
                    </span>
                  </div>

                  {/* Signature colorful icon-tile grid (inspired by reference Collections cards) */}
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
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
                          className={`text-left p-3 rounded-2xl border-2 border-[#111111] transition-all flex flex-col justify-between gap-3 min-h-[104px] ${
                            active
                              ? 'bg-[#FFF9DB] shadow-[4px_4px_0_#111111] -translate-x-0.5 -translate-y-0.5'
                              : 'bg-white shadow-[2px_2px_0_#111111] hover:shadow-[4px_4px_0_#111111] hover:-translate-x-0.5 hover:-translate-y-0.5'
                          }`}
                        >
                          <div className="flex items-start justify-between gap-2 w-full">
                            <span
                              className="nb-icon-tile w-10 h-10"
                              style={{ backgroundColor: opt.color }}
                            >
                              <Icon className="w-5 h-5" strokeWidth={2.25} />
                            </span>
                            <span className="text-[11px] font-medium text-[#111111]/55">
                              {active ? 'Selected' : opt.subtitle}
                            </span>
                          </div>
                          <span className="font-display text-sm font-bold text-[#111111] leading-tight">
                            {opt.label}
                          </span>
                        </button>
                      );
                    })}
                  </div>

                  {selectedSource === 'input' && (
                    <select
                      aria-label="Audio input device"
                      value={selectedInputId}
                      onChange={(e) => setSelectedInputId(e.target.value)}
                      className="h-10 rounded-xl bg-[#FAF9F5] border-2 border-[#111111] px-3 text-xs font-bold text-[#111111] w-full sm:w-auto"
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
                    <div className="p-3 rounded-xl bg-[#FF4F87]/20 border-2 border-[#111111] text-xs font-bold text-[#111111]">
                      {streamError}
                    </div>
                  )}

                  <AudioVisualizer
                    analyser={studioRef.current?.getAnalyser() ?? null}
                    active={streaming}
                    height={94}
                    barCount={44}
                    idleLabel="Waves appear when streaming starts"
                  />

                  <div className="flex items-center gap-3 pt-1">
                    <button
                      type="button"
                      onClick={() =>
                        setStudioSettings((s) => ({ ...s, masterMuted: !s.masterMuted }))
                      }
                      className="min-h-[36px] inline-flex items-center gap-1.5 text-xs font-bold text-[#111111] shrink-0"
                    >
                      {studioSettings.masterMuted ? (
                        <VolumeX className="w-4 h-4 text-[#111111]/45" />
                      ) : (
                        <Volume2 className="w-4 h-4 text-[#111111]" />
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
                    <span className="font-mono tabular-nums text-xs font-bold text-[#111111] w-11 text-right shrink-0">
                      {studioSettings.masterMuted
                        ? '0%'
                        : `${Math.round(studioSettings.masterVolume * 100)}%`}
                    </span>
                  </div>
                </section>
              </div>

              {/* Step 2: Connect phone — Simple 6-digit code FIRST, QR optional */}
              <div className="lg:col-span-5 flex flex-col">
                <span className="nb-folder-tab bg-[#8C6BFF]" aria-hidden="true" />
                <section className="nb-card p-5 sm:p-6 flex-1 flex flex-col justify-between gap-4">
                  <div className="space-y-3">
                    <div>
                      <h2 className="font-display text-xl font-extrabold tracking-tight text-[#111111]">
                        2. Connect phone
                      </h2>
                      <p className="text-xs font-medium text-[#111111]/60 mt-0.5">
                        {connectTab === 'code'
                          ? 'Open this site on your phone and enter the 6-digit code.'
                          : 'Scan with your phone camera or upload a screenshot.'}
                      </p>
                    </div>

                    {/* Clean 2-way toggle: 6-Digit Code (default) vs QR Code */}
                    <div className="grid grid-cols-2 gap-2">
                      <button
                        type="button"
                        onClick={() => setConnectTab('code')}
                        className={`nb-btn min-h-[38px] px-3 py-1.5 text-xs font-bold transition-colors ${
                          connectTab === 'code'
                            ? 'bg-[#FFD426] text-[#111111]'
                            : 'bg-[#FAF9F5] text-[#111111]/70 hover:text-[#111111]'
                        }`}
                      >
                        6-Digit Code
                      </button>
                      <button
                        type="button"
                        onClick={() => setConnectTab('qr')}
                        className={`nb-btn min-h-[38px] px-3 py-1.5 text-xs font-bold transition-colors ${
                          connectTab === 'qr'
                            ? 'bg-[#8C6BFF] text-[#111111]'
                            : 'bg-[#FAF9F5] text-[#111111]/70 hover:text-[#111111]'
                        }`}
                      >
                        QR Code
                      </button>
                    </div>

                    <button
                      type="button"
                      onClick={() => {
                        setAutoApprove((prev) => {
                          const next = !prev;
                          if (next) {
                            for (const r of receiversRef.current) {
                              if (!r.approved && !autoApprovingRef.current.has(r.receiverId)) {
                                autoApprovingRef.current.add(r.receiverId);
                                void approveReceiverRef.current(r.receiverId);
                              }
                            }
                          }
                          return next;
                        });
                      }}
                      className={`w-full min-h-[34px] px-3 py-1 rounded-xl border-2 border-[#111111] text-[11px] font-bold flex items-center justify-between transition-colors ${
                        autoApprove ? 'bg-[#26D052]/25 text-[#111111]' : 'bg-[#FAF9F5] text-[#111111]/75'
                      }`}
                    >
                      <span>Auto-allow devices with code</span>
                      <span className="font-mono">{autoApprove ? 'ON' : 'OFF'}</span>
                    </button>
                  </div>

                  {connectTab === 'code' ? (
                    <div className="flex-1 flex flex-col justify-between gap-4">
                      {session ? (
                        <>
                          {(() => {
                            const ttlMs = session.ttlMs ?? 600_000;
                            const remSec = Math.max(0, Math.floor((ttlMs - codeElapsedMs) / 1000));
                            const mins = Math.floor(remSec / 60);
                            const secs = String(remSec % 60).padStart(2, '0');
                            const formatted = `${session.pairingCode.slice(0, 3)} ${session.pairingCode.slice(3)}`;

                            return (
                              <div className="space-y-3">
                                <div className="rounded-2xl border-[2.5px] border-[#111111] bg-[#FFF9DB] shadow-[4px_4px_0_#111111] py-6 px-4 text-center space-y-2">
                                  <p className="text-[11px] font-bold uppercase tracking-wider text-[#111111]/60">
                                    Pairing Code
                                  </p>
                                  <p className="font-mono tabular-nums font-extrabold text-4xl sm:text-5xl tracking-[0.16em] text-[#111111] select-all">
                                    {formatted}
                                  </p>
                                  <p className="text-xs font-mono tabular-nums font-bold text-[#111111]/65">
                                    {remSec > 0 ? `Valid ${mins}:${secs}` : 'Expired — tap New'}
                                  </p>
                                </div>

                                <div className="flex items-center gap-2">
                                  <button
                                    type="button"
                                    onClick={() => {
                                      const raw = session.pairingCode;
                                      const finish = () => {
                                        setCopiedCode(true);
                                        window.setTimeout(() => setCopiedCode(false), 1800);
                                      };
                                      if (navigator.clipboard?.writeText) {
                                        navigator.clipboard.writeText(raw).then(finish).catch(finish);
                                      } else {
                                        const el = document.createElement('textarea');
                                        el.value = raw;
                                        el.style.position = 'fixed';
                                        el.style.opacity = '0';
                                        document.body.appendChild(el);
                                        el.select();
                                        try {
                                          document.execCommand('copy');
                                        } catch {
                                          // ignore
                                        }
                                        document.body.removeChild(el);
                                        finish();
                                      }
                                    }}
                                    className="nb-btn flex-1 min-h-[40px] px-3 py-2 bg-[#26D052] text-[#111111] text-xs font-bold inline-flex items-center justify-center gap-1.5"
                                  >
                                    {copiedCode ? (
                                      <Check className="w-3.5 h-3.5" strokeWidth={2.5} />
                                    ) : (
                                      <Copy className="w-3.5 h-3.5" strokeWidth={2.5} />
                                    )}
                                    {copiedCode ? 'Copied!' : 'Copy code'}
                                  </button>
                                  <button
                                    type="button"
                                    onClick={regenerateCode}
                                    className="nb-btn min-h-[40px] px-3.5 py-2 bg-white text-[#111111] text-xs font-bold inline-flex items-center justify-center gap-1.5"
                                  >
                                    <RefreshCw className="w-3.5 h-3.5" strokeWidth={2.5} />
                                    New
                                  </button>
                                </div>
                              </div>
                            );
                          })()}

                          <div className="space-y-2.5">
                            <p className="text-xs font-medium text-[#111111]/70 text-center">
                              Open this same website on your phone, type the 6 digits, and tap{' '}
                              <span className="font-bold text-[#111111]">Go</span>.
                            </p>
                            <a
                              href={`/?role=receiver&pair=${session.pairingCode}`}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="nb-btn w-full min-h-[38px] px-3 py-1.5 bg-[#FAF9F5] text-[#111111] text-xs font-bold inline-flex items-center justify-center"
                            >
                              Test receiver in new tab
                            </a>
                          </div>
                        </>
                      ) : (
                        <div className="flex-1 rounded-2xl border-2 border-[#111111] bg-[#FAF9F5] p-5 flex flex-col items-center justify-center text-center gap-3">
                          <p className="text-sm font-extrabold text-[#111111]">
                            {signalingState === 'disconnected'
                              ? 'Code generation failed'
                              : 'Generating 6-digit code…'}
                          </p>
                          {signalingError && (
                            <p className="text-xs font-medium text-[#111111]/80 bg-[#FF4F87]/20 border-2 border-[#111111] rounded-xl px-3 py-2 leading-relaxed">
                              {signalingError}
                            </p>
                          )}
                          {signalingState === 'disconnected' && (
                            <button
                              type="button"
                              onClick={handleRetryConnection}
                              className="nb-btn min-h-[38px] px-4 py-1.5 bg-[#FFD426] text-[#111111] text-xs font-bold inline-flex items-center gap-1.5"
                            >
                              <RefreshCw className="w-3.5 h-3.5" />
                              Retry
                            </button>
                          )}
                        </div>
                      )}

                      {session && (signalingState === 'disconnected' || signalingError) && (
                        <div className="p-3 rounded-xl bg-[#FFE48C] border-2 border-[#111111] flex items-center justify-between gap-2">
                          <span className="text-xs font-bold text-[#111111]">
                            {signalingError || 'Connection lost — auto-reconnecting…'}
                          </span>
                          <button
                            type="button"
                            onClick={handleRetryConnection}
                            className="nb-btn min-h-[32px] px-3 py-1 bg-white text-[#111111] text-xs font-bold shrink-0"
                          >
                            Retry
                          </button>
                        </div>
                      )}
                    </div>
                  ) : (
                    <QrCodePanel
                      session={session}
                      signalingState={signalingState}
                      onRegenerate={regenerateCode}
                      onRetry={handleRetryConnection}
                    />
                  )}
                </section>
              </div>
            </div>

            {/* Step 3: Connected devices */}
            <div>
              <span className="nb-folder-tab bg-[#B6E623]" aria-hidden="true" />
              <section className="nb-card p-5 sm:p-6 space-y-4">
                <div className="flex items-center justify-between gap-2">
                  <h2 className="font-display text-xl font-extrabold tracking-tight text-[#111111]">
                    3. Connected devices
                  </h2>
                  <span className="text-xs font-mono tabular-nums font-bold text-[#111111]/60">
                    {approvedReceivers.length} connected
                  </span>
                </div>

                {approvedReceivers.length === 0 ? (
                  <p className="py-6 text-center text-sm font-medium text-[#111111]/55">
                    No phones connected yet. Enter the 6-digit code (or scan the QR) above to add one or more devices.
                  </p>
                ) : (
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    {approvedReceivers.map((rec, idx) => {
                      const state = rec.telemetry.connectionState;
                      const isConn = state === 'connected';
                      const isBad = state === 'failed' || state === 'disconnected';
                      const statusLabel = isConn
                        ? 'Connected'
                        : state === 'failed'
                          ? 'Failed — check Wi-Fi'
                          : state === 'disconnected'
                            ? 'Disconnected'
                            : 'Connecting…';
                      const tileColor = deviceTileColors[idx % deviceTileColors.length];
                      return (
                        <div
                          key={rec.receiverId}
                          className="rounded-2xl border-2 border-[#111111] bg-[#FAF9F5] p-4 space-y-3"
                        >
                          <div className="flex items-center justify-between gap-3">
                            <div className="flex items-center gap-3 min-w-0">
                              <span
                                className="nb-icon-tile w-10 h-10"
                                style={{ backgroundColor: tileColor }}
                              >
                                <MonitorSpeaker className="w-5 h-5" strokeWidth={2.25} />
                              </span>
                              <div className="min-w-0">
                                <p className="font-display text-sm font-bold text-[#111111] truncate">
                                  {rec.deviceName}
                                </p>
                                <p
                                  className={`text-xs font-bold ${
                                    isConn
                                      ? 'text-[#178A35]'
                                      : isBad
                                        ? 'text-[#C2185B]'
                                        : 'text-[#111111]/60'
                                  }`}
                                >
                                  {statusLabel}
                                  {isConn && rec.telemetry.rttMs !== null
                                    ? ` · ${rec.telemetry.rttMs} ms`
                                    : ''}
                                </p>
                              </div>
                            </div>
                            <div className="flex items-center gap-1.5 shrink-0">
                              {isBad && (
                                <button
                                  type="button"
                                  onClick={() => void establishPeerForReceiver(rec.receiverId)}
                                  className="nb-btn min-h-[34px] px-2.5 py-1 bg-[#FFD426] text-[#111111] text-xs font-bold inline-flex items-center gap-1"
                                >
                                  <RefreshCw className="w-3 h-3" />
                                  Retry
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => kickReceiver(rec.receiverId)}
                                className="nb-btn min-h-[34px] px-2.5 py-1 bg-white text-[#111111] hover:bg-[#FF4F87] text-xs font-bold inline-flex items-center gap-1"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                                Remove
                              </button>
                            </div>
                          </div>

                          <div className="space-y-2 pt-1">
                            <div className="flex items-center gap-3">
                              <button
                                type="button"
                                onClick={() =>
                                  updateReceiverControl(rec.receiverId, { muted: !rec.muted })
                                }
                                className="text-xs font-bold text-[#111111] w-14 shrink-0 text-left inline-flex items-center gap-1"
                              >
                                {rec.muted ? (
                                  <VolumeX className="w-3.5 h-3.5 text-[#111111]/45" />
                                ) : (
                                  <Volume2 className="w-3.5 h-3.5" />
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
                              <span className="font-mono tabular-nums text-xs font-bold text-[#111111] w-10 text-right shrink-0">
                                {rec.muted ? '0%' : `${Math.round(rec.volume * 100)}%`}
                              </span>
                            </div>

                            <div className="flex items-center gap-3">
                              <span className="text-xs font-bold text-[#111111]/70 w-14 shrink-0">
                                Timing
                              </span>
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
                              <span className="font-mono tabular-nums text-xs font-bold text-[#111111] w-12 text-right shrink-0">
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

        {activeTab === 'help' && <WiredBtHelpPanel />}
      </main>
    </div>
  );
}
