import {
  DEFAULT_STUDIO_SETTINGS,
  EQ_FREQUENCIES,
  type AudioSourceKind,
  type StudioEqSettings,
} from '../types/protocol';

export interface ActiveSourceInfo {
  kind: AudioSourceKind;
  label: string;
  fileUrl?: string;
}

/**
 * Real Web Audio API capture & DSP processing engine.
 * Captures system/tab audio, microphone/virtual-cable input, local audio file,
 * or a clean stereo test signal, applies real EQ/bass/treble/high-pass/boost/limiter,
 * exposes an AnalyserNode for real visualization, and outputs a clean MediaStream
 * fed into every connected WebRTC receiver peer.
 */
export class AudioStudioEngine {
  private ctx: AudioContext | null = null;
  private destination: MediaStreamAudioDestinationNode | null = null;
  private analyser: AnalyserNode | null = null;
  private inputGain: GainNode | null = null;
  private highpass: BiquadFilterNode | null = null;
  private eqBands: BiquadFilterNode[] = [];
  private bassFilter: BiquadFilterNode | null = null;
  private trebleFilter: BiquadFilterNode | null = null;
  private boostGain: GainNode | null = null;
  private limiter: DynamicsCompressorNode | null = null;
  private masterGain: GainNode | null = null;
  private monitorGain: GainNode | null = null;

  private activeSourceNode: AudioNode | null = null;
  private activeMediaStream: MediaStream | null = null;
  private activeAudioEl: HTMLAudioElement | null = null;
  private activeFileUrl: string | null = null;
  private toneTimer: number | null = null;
  private toneNodes: { stop: () => void } | null = null;
  private settings: StudioEqSettings = { ...DEFAULT_STUDIO_SETTINGS };
  private sourceInfo: ActiveSourceInfo | null = null;

  public onSourceEnded: ((reason: string) => void) | null = null;

  private ensureGraph(): AudioContext {
    if (this.ctx && this.ctx.state !== 'closed') {
      return this.ctx;
    }

    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const ctx = new AudioCtx({ latencyHint: 'interactive' });
    this.ctx = ctx;

    const inputGain = ctx.createGain();
    const highpass = ctx.createBiquadFilter();
    highpass.type = 'highpass';
    highpass.frequency.value = 18;
    highpass.Q.value = 0.707;

    const eqBands = EQ_FREQUENCIES.map((freq, idx) => {
      const filter = ctx.createBiquadFilter();
      filter.type =
        idx === 0 ? 'lowshelf' : idx === EQ_FREQUENCIES.length - 1 ? 'highshelf' : 'peaking';
      filter.frequency.value = freq;
      filter.Q.value = 1.1;
      filter.gain.value = this.settings.bands[idx] || 0;
      return filter;
    });

    const bassFilter = ctx.createBiquadFilter();
    bassFilter.type = 'lowshelf';
    bassFilter.frequency.value = 110;
    bassFilter.gain.value = this.settings.bassGainDb;

    const trebleFilter = ctx.createBiquadFilter();
    trebleFilter.type = 'highshelf';
    trebleFilter.frequency.value = 6500;
    trebleFilter.gain.value = this.settings.trebleGainDb;

    const boostGain = ctx.createGain();
    boostGain.gain.value = Math.pow(10, this.settings.boostDb / 20);

    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -1.5;
    limiter.knee.value = 0;
    limiter.ratio.value = 20;
    limiter.attack.value = 0.002;
    limiter.release.value = 0.08;

    const masterGain = ctx.createGain();
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 1024;
    analyser.smoothingTimeConstant = 0.78;

    const destination = ctx.createMediaStreamDestination();
    destination.channelCount = 2;

    const monitorGain = ctx.createGain();
    monitorGain.gain.value = this.settings.localMonitor ? 1 : 0;

    // Connect chain
    inputGain.connect(highpass);
    let cursor: AudioNode = highpass;
    for (const band of eqBands) {
      cursor.connect(band);
      cursor = band;
    }
    cursor.connect(bassFilter);
    bassFilter.connect(trebleFilter);
    trebleFilter.connect(boostGain);
    boostGain.connect(limiter);
    limiter.connect(masterGain);
    masterGain.connect(analyser);
    analyser.connect(destination);
    masterGain.connect(monitorGain);
    monitorGain.connect(ctx.destination);

    this.inputGain = inputGain;
    this.highpass = highpass;
    this.eqBands = eqBands;
    this.bassFilter = bassFilter;
    this.trebleFilter = trebleFilter;
    this.boostGain = boostGain;
    this.limiter = limiter;
    this.masterGain = masterGain;
    this.analyser = analyser;
    this.destination = destination;
    this.monitorGain = monitorGain;

    this.applySettings(this.settings);
    return ctx;
  }

  public applySettings(next: StudioEqSettings): void {
    this.settings = { ...next, bands: [...next.bands] as StudioEqSettings['bands'] };
    if (!this.ctx || this.ctx.state === 'closed') return;
    const now = this.ctx.currentTime;

    if (this.highpass) {
      // Subtle rumble/hum reduction filter (85Hz high-pass when enabled)
      this.highpass.frequency.setTargetAtTime(next.noiseReduction ? 85 : 18, now, 0.03);
    }

    this.eqBands.forEach((band, idx) => {
      band.gain.setTargetAtTime(next.bands[idx] ?? 0, now, 0.03);
    });

    if (this.bassFilter) {
      this.bassFilter.gain.setTargetAtTime(next.bassGainDb, now, 0.03);
    }
    if (this.trebleFilter) {
      this.trebleFilter.gain.setTargetAtTime(next.trebleGainDb, now, 0.03);
    }
    if (this.boostGain) {
      const linearBoost = Math.pow(10, Math.max(0, Math.min(12, next.boostDb)) / 20);
      this.boostGain.gain.setTargetAtTime(linearBoost, now, 0.03);
    }
    if (this.limiter) {
      // When limiter is on, hard-cap peaks at -1.5 dBFS; when off, gentle safety ceiling at -0.2 dBFS
      this.limiter.threshold.setTargetAtTime(next.limiterEnabled ? -1.5 : 0, now, 0.02);
      this.limiter.ratio.setTargetAtTime(next.limiterEnabled ? 20 : 1.5, now, 0.02);
    }
    if (this.masterGain) {
      const vol = next.masterMuted ? 0 : Math.max(0, Math.min(1.5, next.masterVolume));
      this.masterGain.gain.setTargetAtTime(vol, now, 0.02);
    }
    if (this.monitorGain) {
      this.monitorGain.gain.setTargetAtTime(next.localMonitor ? 1 : 0, now, 0.02);
    }
  }

  public getOutputStream(): MediaStream | null {
    return this.destination?.stream ?? null;
  }

  public getAnalyser(): AnalyserNode | null {
    return this.analyser;
  }

  public getSampleRate(): number | null {
    return this.ctx?.sampleRate ?? null;
  }

  public getSourceInfo(): ActiveSourceInfo | null {
    return this.sourceInfo;
  }

  public getMediaElement(): HTMLAudioElement | null {
    return this.activeAudioEl;
  }

  public getPeakReductionDb(): number {
    if (!this.limiter || !this.settings.limiterEnabled) return 0;
    return Math.round(Math.abs(this.limiter.reduction) * 10) / 10;
  }

  public async startSystemOrTabCapture(kind: 'system' | 'tab'): Promise<MediaStream> {
    const ctx = this.ensureGraph();
    if (ctx.state === 'suspended') await ctx.resume();

    if (!navigator.mediaDevices?.getDisplayMedia) {
      throw new Error('This browser does not support screen/tab audio capture. Try Audio Input or a local file.');
    }

    const displayStream = await navigator.mediaDevices.getDisplayMedia({
      video: { width: { ideal: 640 }, height: { ideal: 360 }, frameRate: { ideal: 5 } },
      audio: {
        echoCancellation: false,
        noiseSuppression: this.settings.noiseReduction,
        autoGainControl: false,
      } as MediaTrackConstraints,
    });

    const audioTracks = displayStream.getAudioTracks();
    // We only transmit audio; stop captured video frames immediately to save CPU/RAM
    displayStream.getVideoTracks().forEach((track) => {
      track.stop();
      displayStream.removeTrack(track);
    });

    if (audioTracks.length === 0) {
      throw new Error(
        kind === 'system'
          ? 'No audio track was shared. Re-try and check "Also share system audio" (or choose a browser tab with "Share tab audio").'
          : 'No tab audio track was shared. Re-try and make sure "Share tab audio" is checked in the browser picker.',
      );
    }

    this.stopCurrentSource();
    this.activeMediaStream = displayStream;

    const audioTrack = audioTracks[0];
    const sourceLabel =
      audioTrack.label && audioTrack.label !== 'System Audio'
        ? audioTrack.label
        : kind === 'system'
          ? 'System Audio'
          : 'Browser Tab Audio';

    audioTrack.addEventListener('ended', () => {
      this.stopCurrentSource();
      this.onSourceEnded?.('Screen/tab sharing stopped by user or browser.');
    });

    const sourceNode = ctx.createMediaStreamSource(new MediaStream([audioTrack]));
    sourceNode.connect(this.inputGain!);
    this.activeSourceNode = sourceNode;
    this.sourceInfo = { kind, label: sourceLabel };

    return this.destination!.stream;
  }

  public async startAudioInput(deviceId?: string, label?: string): Promise<MediaStream> {
    const ctx = this.ensureGraph();
    if (ctx.state === 'suspended') await ctx.resume();

    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error('Microphone / audio input capture is unavailable in this browser context.');
    }

    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        deviceId: deviceId ? { exact: deviceId } : undefined,
        echoCancellation: false,
        noiseSuppression: this.settings.noiseReduction,
        autoGainControl: false,
      },
      video: false,
    });

    this.stopCurrentSource();
    this.activeMediaStream = stream;

    const track = stream.getAudioTracks()[0];
    track?.addEventListener('ended', () => {
      this.stopCurrentSource();
      this.onSourceEnded?.('Audio input device disconnected.');
    });

    const sourceNode = ctx.createMediaStreamSource(stream);
    sourceNode.connect(this.inputGain!);
    this.activeSourceNode = sourceNode;
    this.sourceInfo = {
      kind: 'input',
      label: label || track?.label || 'Audio Input',
    };

    return this.destination!.stream;
  }

  public async startLocalFile(file: File): Promise<MediaStream> {
    const ctx = this.ensureGraph();
    if (ctx.state === 'suspended') await ctx.resume();

    this.stopCurrentSource();

    const objectUrl = URL.createObjectURL(file);
    const audioEl = new Audio();
    audioEl.src = objectUrl;
    audioEl.crossOrigin = 'anonymous';
    audioEl.loop = false;
    audioEl.preload = 'auto';

    audioEl.addEventListener('ended', () => {
      this.onSourceEnded?.('Finished playing local audio file.');
    });

    const sourceNode = ctx.createMediaElementSource(audioEl);
    sourceNode.connect(this.inputGain!);
    await audioEl.play();

    this.activeFileUrl = objectUrl;
    this.activeAudioEl = audioEl;
    this.activeSourceNode = sourceNode;
    this.sourceInfo = {
      kind: 'file',
      label: file.name,
      fileUrl: objectUrl,
    };

    return this.destination!.stream;
  }

  public async startTestTone(): Promise<MediaStream> {
    const ctx = this.ensureGraph();
    if (ctx.state === 'suspended') await ctx.resume();

    this.stopCurrentSource();

    const toneBus = ctx.createGain();
    toneBus.gain.value = 0.28;
    toneBus.connect(this.inputGain!);

    // Warm harmonic stereo chord + soft rhythmic pulse for verifying sync across phones
    const chord = [220, 277.18, 329.63, 440];
    let step = 0;
    const playPulse = () => {
      if (!this.ctx || this.ctx.state === 'closed') return;
      const now = this.ctx.currentTime;
      const freq = chord[step % chord.length];
      step++;

      const osc = this.ctx.createOscillator();
      const sub = this.ctx.createOscillator();
      const env = this.ctx.createGain();

      osc.type = 'triangle';
      osc.frequency.setValueAtTime(freq, now);
      sub.type = 'sine';
      sub.frequency.setValueAtTime(freq / 2, now);

      env.gain.setValueAtTime(0.0001, now);
      env.gain.linearRampToValueAtTime(0.6, now + 0.015);
      env.gain.exponentialRampToValueAtTime(0.0001, now + 0.55);

      osc.connect(env);
      sub.connect(env);
      env.connect(toneBus);

      osc.start(now);
      sub.start(now);
      osc.stop(now + 0.6);
      sub.stop(now + 0.6);
    };

    playPulse();
    const timer = window.setInterval(playPulse, 750);

    this.toneTimer = timer;
    this.toneNodes = {
      stop: () => {
        window.clearInterval(timer);
        try {
          toneBus.disconnect();
        } catch {
          // ignore
        }
      },
    };
    this.activeSourceNode = toneBus;
    this.sourceInfo = {
      kind: 'tone',
      label: 'Sync Pulse Tone (220–440 Hz)',
    };

    return this.destination!.stream;
  }

  public stopCurrentSource(): void {
    if (this.toneTimer !== null) {
      window.clearInterval(this.toneTimer);
      this.toneTimer = null;
    }
    if (this.toneNodes) {
      this.toneNodes.stop();
      this.toneNodes = null;
    }
    if (this.activeAudioEl) {
      this.activeAudioEl.pause();
      this.activeAudioEl.removeAttribute('src');
      this.activeAudioEl.load();
      this.activeAudioEl = null;
    }
    if (this.activeFileUrl) {
      URL.revokeObjectURL(this.activeFileUrl);
      this.activeFileUrl = null;
    }
    if (this.activeMediaStream) {
      this.activeMediaStream.getTracks().forEach((track) => track.stop());
      this.activeMediaStream = null;
    }
    if (this.activeSourceNode) {
      try {
        this.activeSourceNode.disconnect();
      } catch {
        // ignore
      }
      this.activeSourceNode = null;
    }
    this.sourceInfo = null;
  }

  public dispose(): void {
    this.stopCurrentSource();
    if (this.ctx && this.ctx.state !== 'closed') {
      void this.ctx.close();
    }
    this.ctx = null;
    this.destination = null;
    this.analyser = null;
  }
}

export async function listAudioInputDevices(): Promise<MediaDeviceInfo[]> {
  if (!navigator.mediaDevices?.enumerateDevices) return [];
  const devices = await navigator.mediaDevices.enumerateDevices();
  return devices.filter((d) => d.kind === 'audioinput');
}
