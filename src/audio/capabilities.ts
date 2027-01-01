export interface DeviceCapabilities {
  isSecureContext: boolean;
  hasGetDisplayMedia: boolean;
  hasGetUserMedia: boolean;
  hasWebRTC: boolean;
  hasWebAudio: boolean;
  hasJitterBufferTarget: boolean;
  hasWebBluetooth: boolean;
  hasWebUsb: boolean;
  hasWebSerial: boolean;
  hasFullscreen: boolean;
  isMobile: boolean;
  osName: string;
  browserName: string;
  systemAudioSupportNote: string;
  systemAudioLevel: 'supported' | 'partial' | 'unsupported';
}

export function detectDeviceCapabilities(): DeviceCapabilities {
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
  const isIOS = /iPhone|iPad|iPod/i.test(ua);
  const isAndroid = /Android/i.test(ua);
  const isMac = /Mac OS X/i.test(ua) && !isIOS;
  const isWindows = /Windows/i.test(ua);
  const isLinux = /Linux/i.test(ua) && !isAndroid;

  const isEdge = /Edg\//i.test(ua);
  const isChrome = /Chrome\//i.test(ua) && !isEdge;
  const isFirefox = /Firefox\//i.test(ua);
  const isSafari = /Safari\//i.test(ua) && !isChrome && !isEdge;

  let osName = 'Unknown OS';
  if (isIOS) osName = 'iOS';
  else if (isAndroid) osName = 'Android';
  else if (isWindows) osName = 'Windows';
  else if (isMac) osName = 'macOS';
  else if (isLinux) osName = 'Linux';

  let browserName = 'Browser';
  if (isEdge) browserName = 'Microsoft Edge';
  else if (isChrome) browserName = 'Google Chrome';
  else if (isFirefox) browserName = 'Firefox';
  else if (isSafari) browserName = 'Safari';

  const isMobile = isIOS || isAndroid || /Mobi/i.test(ua);
  const isSecureContext = typeof window !== 'undefined' ? window.isSecureContext : false;
  const hasGetDisplayMedia = Boolean(
    typeof navigator !== 'undefined' && navigator.mediaDevices?.getDisplayMedia,
  );
  const hasGetUserMedia = Boolean(
    typeof navigator !== 'undefined' && navigator.mediaDevices?.getUserMedia,
  );
  const hasWebRTC = typeof RTCPeerConnection !== 'undefined';
  const hasWebAudio =
    typeof window !== 'undefined' &&
    Boolean(window.AudioContext || (window as unknown as { webkitAudioContext?: unknown }).webkitAudioContext);

  const hasJitterBufferTarget =
    typeof RTCRtpReceiver !== 'undefined' &&
    'jitterBufferTarget' in RTCRtpReceiver.prototype;

  const nav = typeof navigator !== 'undefined' ? (navigator as unknown as Record<string, unknown>) : {};
  const hasWebBluetooth = Boolean(nav.bluetooth);
  const hasWebUsb = Boolean(nav.usb);
  const hasWebSerial = Boolean(nav.serial);
  const hasFullscreen =
    typeof document !== 'undefined' && Boolean(document.documentElement.requestFullscreen);

  let systemAudioLevel: 'supported' | 'partial' | 'unsupported' = 'unsupported';
  let systemAudioSupportNote =
    'Screen/system audio capture is unavailable on this browser. Use a local audio file, audio input, or the built-in test tone.';

  if (isMobile) {
    systemAudioLevel = 'unsupported';
    systemAudioSupportNote =
      `${osName} browsers do not allow web apps to capture system audio. Mobile devices work best as SoundLink receivers.`;
  } else if (isWindows && (isChrome || isEdge)) {
    systemAudioLevel = 'supported';
    systemAudioSupportNote =
      'Full system audio (Entire Screen) and Browser Tab audio are supported in this browser. Enable "Also share system audio" in the picker.';
  } else if (isMac && (isChrome || isEdge)) {
    systemAudioLevel = 'partial';
    systemAudioSupportNote =
      'Browser Tab audio works natively. For full macOS system audio, route through a virtual driver (like BlackHole) using the Audio Input source, or use a native companion app.';
  } else if (isLinux && (isChrome || isEdge)) {
    systemAudioLevel = 'partial';
    systemAudioSupportNote =
      'Browser Tab audio works natively. Full system audio depends on PipeWire/PulseAudio monitor devices or the Audio Input loopback source.';
  } else if (isFirefox || isSafari) {
    systemAudioLevel = 'partial';
    systemAudioSupportNote =
      `${browserName} has limited display-audio capture. Audio Input (virtual cable/mic), Local File playback, or Chrome/Edge for tab audio are recommended.`;
  }

  return {
    isSecureContext,
    hasGetDisplayMedia,
    hasGetUserMedia,
    hasWebRTC,
    hasWebAudio,
    hasJitterBufferTarget,
    hasWebBluetooth,
    hasWebUsb,
    hasWebSerial,
    hasFullscreen,
    isMobile,
    osName,
    browserName,
    systemAudioSupportNote,
    systemAudioLevel,
  };
}

export function getShortDeviceName(): string {
  const caps = detectDeviceCapabilities();
  if (caps.isMobile) {
    return `${caps.osName} Phone (${caps.browserName.replace('Google ', '').replace('Microsoft ', '')})`;
  }
  return `${caps.osName} ${caps.browserName.replace('Google ', '').replace('Microsoft ', '')}`;
}
