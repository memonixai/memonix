// Request log (core, MNX-083): one local row per request. Onboarding reads the first MCP call
// from it; the hosted cloud also builds its admin analytics on it. Nothing leaves the server.
import type { DbClient } from "../db/client.js";
import { newId } from "../lib/auth.js";
import { normalizeCountryCode } from "../lib/geo.js";

const BOT_PATTERNS: Array<{ name: string; regex: RegExp }> = [
  { name: "GPTBot", regex: /GPTBot/i },
  { name: "OAI-SearchBot", regex: /OAI-SearchBot/i },
  { name: "ChatGPT-User", regex: /ChatGPT-User/i },
  { name: "ClaudeBot", regex: /ClaudeBot|Claude-Web|anthropic-ai/i },
  { name: "Google-Extended", regex: /Google-Extended/i },
  { name: "Googlebot", regex: /Googlebot/i },
  { name: "PerplexityBot", regex: /PerplexityBot/i },
  { name: "Bingbot", regex: /bingbot/i },
  { name: "Applebot", regex: /Applebot/i },
  { name: "Meta-ExternalAgent", regex: /Meta-ExternalAgent|FacebookBot/i },
  { name: "DuckDuckBot", regex: /DuckDuckBot/i },
];

export function detectBot(userAgent: string | undefined | null): {
  isBot: boolean;
  botName: string | null;
} {
  if (!userAgent) return { isBot: false, botName: null };
  for (const pattern of BOT_PATTERNS) {
    if (pattern.regex.test(userAgent)) {
      return { isBot: true, botName: pattern.name };
    }
  }
  if (/bot|crawler|spider|slurp|archiver/i.test(userAgent)) {
    return { isBot: true, botName: "Other Crawler" };
  }
  return { isBot: false, botName: null };
}

export function normalizeRoutePath(rawPath: string): string {
  const pathOnly = rawPath.split("?")[0] || "/";
  return pathOnly
    .replace(/\/(usr|org|team|prj|skl|doc|chk|mem|cnv|tok|tol|req|evt)_[A-Za-z0-9_-]+/g, "/:id")
    .replace(/\/api\/skills\/[^/]+\/files\/.+$/, "/api/skills/:slug/files/:path")
    .replace(/\/api\/skills\/[^/]+\/move$/, "/api/skills/:slug/move")
    .replace(/\/api\/skills\/(?!$)[^/]+$/, "/api/skills/:slug")
    .replace(/\/api\/conversations\/[^/]+$/, "/api/conversations/:id");
}

export interface RequestLogInput {
  method: string;
  path: string;
  routeGroup: "mcp" | "api" | "public" | "health";
  statusCode: number;
  durationMs: number;
  userId?: string | null;
  orgId?: string | null;
  mcpMethod?: string | null;
  mcpTool?: string | null;
  userAgent?: string | null;
  country?: string | null;
}

export async function recordRequestLog(db: DbClient, input: RequestLogInput): Promise<void> {
  try {
    const { isBot, botName } = detectBot(input.userAgent);
    await db.query(
      `INSERT INTO request_logs (
        id, method, path, route_group, status_code, duration_ms,
        user_id, org_id, mcp_method, mcp_tool, user_agent, is_bot, bot_name, country
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
      [
        newId("req"),
        input.method.toUpperCase(),
        normalizeRoutePath(input.path),
        input.routeGroup,
        input.statusCode,
        Math.round(input.durationMs * 100) / 100,
        input.userId ?? null,
        input.orgId ?? null,
        input.mcpMethod ?? null,
        input.mcpTool ?? null,
        input.userAgent ? input.userAgent.slice(0, 300) : null,
        isBot,
        botName,
        normalizeCountryCode(input.country),
      ],
    );
  } catch {
    // Telemetry must never break primary request handling
  }
}
