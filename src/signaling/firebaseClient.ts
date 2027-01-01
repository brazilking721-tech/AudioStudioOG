import { getApps, initializeApp, type FirebaseApp } from 'firebase/app';
import { getAuth, signInAnonymously, type Auth, type User } from 'firebase/auth';
import { getDatabase, type Database } from 'firebase/database';

export type SignalingErrorCode =
  | 'config-missing'
  | 'auth-disabled'
  | 'permission-denied'
  | 'wrong-code'
  | 'code-expired'
  | 'code-generation-failed'
  | 'connection-lost'
  | 'room-full'
  | 'unknown';

export class SignalingError extends Error {
  public readonly code: SignalingErrorCode;

  constructor(code: SignalingErrorCode, message: string) {
    super(message);
    this.name = 'SignalingError';
    this.code = code;
  }
}

export interface FirebaseEnvStatus {
  configured: boolean;
  missingVars: string[];
  databaseUrl: string | null;
  projectId: string | null;
}

// Public Firebase Web client config provided for the `audiostudioog` project.
// VITE_FIREBASE_* environment variables (e.g. in Netlify) always override these defaults.
const DEFAULT_FIREBASE_CONFIG = {
  apiKey: 'AIzaSyAn4RDZ4Dnx2CMt2sBrhn_t3JuNensJEkE',
  authDomain: 'audiostudioog.firebaseapp.com',
  databaseURL: 'https://audiostudioog-default-rtdb.asia-southeast1.firebasedatabase.app',
  projectId: 'audiostudioog',
  storageBucket: 'audiostudioog.firebasestorage.app',
  messagingSenderId: '1094790178254',
  appId: '1:1094790178254:web:c308ef412f0cd9b13b779f',
} as const;

type FirebaseConfigKey = keyof typeof DEFAULT_FIREBASE_CONFIG;

const ENV_KEY_MAP: Record<FirebaseConfigKey, string> = {
  apiKey: 'VITE_FIREBASE_API_KEY',
  authDomain: 'VITE_FIREBASE_AUTH_DOMAIN',
  databaseURL: 'VITE_FIREBASE_DATABASE_URL',
  projectId: 'VITE_FIREBASE_PROJECT_ID',
  storageBucket: 'VITE_FIREBASE_STORAGE_BUCKET',
  messagingSenderId: 'VITE_FIREBASE_MESSAGING_SENDER_ID',
  appId: 'VITE_FIREBASE_APP_ID',
};

const REQUIRED_FIELDS: FirebaseConfigKey[] = [
  'apiKey',
  'authDomain',
  'databaseURL',
  'projectId',
  'appId',
];

function readEnv(key: string): string {
  const val = (import.meta.env as Record<string, unknown>)[key];
  if (typeof val !== 'string') return '';
  const trimmed = val.trim();
  if (!trimmed || trimmed.startsWith('YOUR_')) return '';
  return trimmed;
}

function getResolvedFirebaseConfig(): Record<FirebaseConfigKey, string> {
  return {
    apiKey: readEnv(ENV_KEY_MAP.apiKey) || DEFAULT_FIREBASE_CONFIG.apiKey,
    authDomain: readEnv(ENV_KEY_MAP.authDomain) || DEFAULT_FIREBASE_CONFIG.authDomain,
    databaseURL: readEnv(ENV_KEY_MAP.databaseURL) || DEFAULT_FIREBASE_CONFIG.databaseURL,
    projectId: readEnv(ENV_KEY_MAP.projectId) || DEFAULT_FIREBASE_CONFIG.projectId,
    storageBucket: readEnv(ENV_KEY_MAP.storageBucket) || DEFAULT_FIREBASE_CONFIG.storageBucket,
    messagingSenderId:
      readEnv(ENV_KEY_MAP.messagingSenderId) || DEFAULT_FIREBASE_CONFIG.messagingSenderId,
    appId: readEnv(ENV_KEY_MAP.appId) || DEFAULT_FIREBASE_CONFIG.appId,
  };
}

export function getFirebaseEnvStatus(): FirebaseEnvStatus {
  const resolved = getResolvedFirebaseConfig();
  const missingVars = REQUIRED_FIELDS.filter((field) => !resolved[field]).map(
    (field) => ENV_KEY_MAP[field],
  );

  return {
    configured: missingVars.length === 0,
    missingVars,
    databaseUrl: resolved.databaseURL || null,
    projectId: resolved.projectId || null,
  };
}

export function isFirebaseConfigured(): boolean {
  return getFirebaseEnvStatus().configured;
}

export function mapFirebaseError(err: unknown, fallbackCode: SignalingErrorCode): SignalingError {
  if (err instanceof SignalingError) return err;

  const rawCode =
    err && typeof err === 'object' && 'code' in err ? String((err as { code?: unknown }).code) : '';
  const rawMsg = err instanceof Error ? err.message : String(err || '');
  const combined = `${rawCode} ${rawMsg}`.toLowerCase();

  if (
    combined.includes('permission_denied') ||
    combined.includes('permission-denied') ||
    combined.includes('permission denied')
  ) {
    return new SignalingError(
      'permission-denied',
      'Permission denied by Firebase Realtime Database rules. Publish the rules from database.rules.json and verify Anonymous sign-in is enabled.',
    );
  }

  if (
    combined.includes('operation-not-allowed') ||
    combined.includes('admin-restricted-operation') ||
    combined.includes('configuration-not-found')
  ) {
    return new SignalingError(
      'auth-disabled',
      'Anonymous Authentication is disabled in Firebase. Open Firebase Console -> Authentication -> Sign-in method -> Enable Anonymous.',
    );
  }

  if (
    combined.includes('different region') ||
    combined.includes('invalid database') ||
    combined.includes('databaseurl') ||
    combined.includes('does not exist')
  ) {
    return new SignalingError(
      'config-missing',
      'Realtime Database URL mismatch. Create Realtime Database in Firebase Console and set VITE_FIREBASE_DATABASE_URL to your exact database URL in Netlify.',
    );
  }

  if (
    combined.includes('network-request-failed') ||
    combined.includes('disconnected') ||
    combined.includes('offline') ||
    combined.includes('failed to fetch')
  ) {
    return new SignalingError(
      'connection-lost',
      'Connection lost. Check your Wi-Fi or mobile data and tap Retry.',
    );
  }

  return new SignalingError(
    fallbackCode,
    rawMsg || 'Could not reach Firebase Realtime Database. Tap Retry to try again.',
  );
}

let cachedApp: FirebaseApp | null = null;
let cachedAuth: Auth | null = null;
let cachedDb: Database | null = null;
let authPromise: Promise<User> | null = null;

export interface FirebaseServices {
  app: FirebaseApp;
  auth: Auth;
  db: Database;
  uid: string;
}

export async function ensureFirebaseReady(): Promise<FirebaseServices> {
  const status = getFirebaseEnvStatus();
  if (!status.configured) {
    throw new SignalingError(
      'config-missing',
      `Code generation failed — Firebase is not configured yet. Add ${status.missingVars.join(', ')} in Netlify Environment variables and redeploy.`,
    );
  }

  const config = getResolvedFirebaseConfig();

  if (!cachedApp) {
    const existing = getApps()[0];
    cachedApp =
      existing ||
      initializeApp({
        apiKey: config.apiKey,
        authDomain: config.authDomain,
        databaseURL: config.databaseURL,
        projectId: config.projectId,
        storageBucket: config.storageBucket || undefined,
        messagingSenderId: config.messagingSenderId || undefined,
        appId: config.appId,
      });
  }

  if (!cachedAuth) cachedAuth = getAuth(cachedApp);
  if (!cachedDb) cachedDb = getDatabase(cachedApp, config.databaseURL);

  try {
    let user = cachedAuth.currentUser;
    if (!user) {
      if (!authPromise) {
        authPromise = signInAnonymously(cachedAuth)
          .then((cred) => cred.user)
          .finally(() => {
            authPromise = null;
          });
      }
      user = await authPromise;
    }

    return {
      app: cachedApp,
      auth: cachedAuth,
      db: cachedDb,
      uid: user.uid,
    };
  } catch (err) {
    throw mapFirebaseError(err, 'code-generation-failed');
  }
}
