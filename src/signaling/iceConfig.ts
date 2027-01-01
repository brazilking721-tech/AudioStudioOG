import type { IceServerConfig } from '../types/protocol';

const DEFAULT_STUN_SERVERS = [
  'stun:stun.l.google.com:19302',
  'stun:stun1.l.google.com:19302',
  'stun:stun2.l.google.com:19302',
  'stun:stun.cloudflare.com:3478',
];

export interface ExtendedIceConfig extends IceServerConfig {
  stunCount: number;
  turnUrl: string | null;
}

/**
 * Returns WebRTC STUN + optional TURN ICE configuration for static hosting (Netlify).
 *
 * To support restrictive mobile networks (4G/5G/different Wi-Fi/corporate firewalls),
 * set these environment variables in Netlify (Site configuration -> Environment variables)
 * or in your local `.env` file:
 *   VITE_TURN_URL="turn:your-turn-server.example.com:3478"
 *   VITE_TURN_USERNAME="your-username"
 *   VITE_TURN_CREDENTIAL="your-credential"
 *   (Optional) VITE_STUN_URLS="stun:stun.l.google.com:19302,stun:stun.cloudflare.com:3478"
 */
export function getClientIceConfig(): ExtendedIceConfig {
  const env = import.meta.env;
  const stunRaw = typeof env.VITE_STUN_URLS === 'string' ? env.VITE_STUN_URLS.trim() : '';
  const stunUrls = stunRaw
    ? stunRaw
        .split(',')
        .map((s) => s.trim())
        .filter((s) => s.startsWith('stun:') || s.startsWith('stuns:'))
    : DEFAULT_STUN_SERVERS;

  const finalStunUrls = stunUrls.length > 0 ? stunUrls : DEFAULT_STUN_SERVERS;
  const iceServers: RTCIceServer[] = [{ urls: finalStunUrls }];

  const turnUrlRaw = typeof env.VITE_TURN_URL === 'string' ? env.VITE_TURN_URL.trim() : '';
  let hasTurn = false;
  let activeTurnUrl: string | null = null;

  if (turnUrlRaw && (turnUrlRaw.startsWith('turn:') || turnUrlRaw.startsWith('turns:'))) {
    const turnUrls = turnUrlRaw
      .split(',')
      .map((s) => s.trim())
      .filter((s) => s.startsWith('turn:') || s.startsWith('turns:'));

    if (turnUrls.length > 0) {
      const turnEntry: RTCIceServer = { urls: turnUrls.length === 1 ? turnUrls[0] : turnUrls };
      const username =
        typeof env.VITE_TURN_USERNAME === 'string' ? env.VITE_TURN_USERNAME.trim() : '';
      const credential =
        typeof env.VITE_TURN_CREDENTIAL === 'string' ? env.VITE_TURN_CREDENTIAL.trim() : '';
      if (username) turnEntry.username = username;
      if (credential) turnEntry.credential = credential;
      iceServers.push(turnEntry);
      hasTurn = true;
      activeTurnUrl = turnUrls[0];
    }
  }

  return {
    iceServers,
    hasTurn,
    stunCount: finalStunUrls.length,
    turnUrl: activeTurnUrl,
  };
}
