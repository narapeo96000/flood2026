import type { Session } from './lib/auth';

export interface Env {
  DB: D1Database;
  KV: KVNamespace;
  IMAGES: R2Bucket;
  ASSETS: Fetcher;
  APP_NAME: string;
  DEFAULT_PROVINCE: string;
  PROVINCE_CODE: string;
  MAP_CENTER: string;
  RISK_CM: string;
  SEVERE_CM: string;
  PUSH_BATCH: string;
  PUSH_SUBJECT: string;
  THAIWATER_SERVER?: string;
  VAPID_PUBLIC_KEY?: string;
  VAPID_PRIVATE_JWK?: string;
  SESSION_SECRET?: string;
  LINE_CHANNEL_ID?: string;
  LINE_CHANNEL_SECRET?: string;
  SHEETS_SYNC_KEY?: string;
  LINE_MESSAGING_TOKEN?: string;
}

export type AppEnv = {
  Bindings: Env;
  Variables: { session: Session };
};
