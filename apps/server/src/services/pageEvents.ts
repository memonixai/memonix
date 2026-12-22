// Page and product events (landing views, onboarding steps). Core: onboarding reads them back.
import type { DbClient } from "../db/client.js";
import { newId } from "../lib/auth.js";
import { normalizeCountryCode } from "../lib/geo.js";

export interface PageEventInput {
  eventType: string;
  path?: string;
  referrer?: string | null;
  visitorId?: string | null;
  userId?: string | null;
  userAgent?: string | null;
  country?: string | null;
  metadata?: Record<string, unknown>;
}

export async function recordPageEvent(db: DbClient, input: PageEventInput): Promise<void> {
  await db.query(
    `INSERT INTO page_events (id, event_type, path, referrer, visitor_id, user_id, user_agent, metadata, country)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9)`,
    [
      newId("evt"),
      input.eventType.slice(0, 64),
      (input.path || "/").slice(0, 200),
      input.referrer ? input.referrer.slice(0, 300) : null,
      input.visitorId ? input.visitorId.slice(0, 100) : null,
      input.userId ?? null,
      input.userAgent ? input.userAgent.slice(0, 300) : null,
      JSON.stringify(input.metadata ?? {}),
      normalizeCountryCode(input.country),
    ],
  );
}
