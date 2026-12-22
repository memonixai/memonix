import { serve } from "@hono/node-server";
import { createApp } from "./app.js";
import { assertProductionConfig, config } from "./config.js";
import { getDb } from "./db/client.js";
import { captureError, flushMonitoring, initMonitoring, isMonitoringEnabled } from "./lib/monitoring.js";
import { runMigrations } from "./db/schema.js";
import { DEV_DEMO_EMAIL, DEV_DEMO_PASSWORD, DEV_MCP_TOKEN, ensureSeedData } from "./db/seed.js";
import { edition, loadEdition } from "./edition.js";
import { startSessionRetentionScheduler } from "./services/sessionRetention.js";
import { encryptLegacyToolSecrets } from "./services/tools.js";

// MNX-037: before anything else, so startup failures are reported too. No-op without SENTRY_DSN.
initMonitoring();

async function main() {
  assertProductionConfig();
  // The hosted cloud registers its plugin here; the open-source core keeps the community defaults.
  await loadEdition();
  const db = await getDb();
  await runMigrations(db);
  // Demo data ships a public login + MCP token; never seed it in production
  // unless explicitly requested.
  const seedDemo =
    process.env.NODE_ENV !== "production" || process.env.SEED_DEMO_DATA?.trim().toLowerCase() === "true";
  if (seedDemo) await ensureSeedData(db);
  // MNX-062: tool header/env values are encrypted at rest; convert rows stored before that.
  const reencrypted = await encryptLegacyToolSecrets(db);
  if (reencrypted > 0) console.log(`  Encrypted stored secrets of ${reencrypted} tool(s)`);
  for (const hook of edition().onStartup) await hook(db);

  const app = createApp(db);

  // MNX-021: daily session-retention job by plan (Free 30d, Pro 365d, Workspace/Self-Hosted admin setting).
  startSessionRetentionScheduler(db);

  serve(
    {
      fetch: app.fetch,
      port: config.port,
      hostname: config.host,
    },
    (info) => {
      console.log(`Memonix server listening on http://localhost:${info.port}`);
      console.log(`  Edition: ${edition().name}`);
      console.log(`  DB driver: ${db.driver}`);
      console.log(
        `  Embeddings: ${config.embeddingProvider}` +
          (config.embeddingProvider === "openai"
            ? ` (${config.embeddingModel}, ${config.embeddingDims}d)`
            : ` (feature-hash-${config.embeddingDims})`),
      );
      if (config.embeddingProvider === "openai" && !config.openaiApiKey) {
        console.warn(
          "  WARNING: EMBEDDING_PROVIDER=openai is set without OPENAI_API_KEY; embeddings will fall back to local hashing.",
        );
      }
      console.log(`  MCP endpoint: http://localhost:${info.port}/mcp`);
      console.log(`  Error monitoring: ${isMonitoringEnabled() ? "Sentry" : "off (set SENTRY_DSN)"}`);
      if (seedDemo) {
        console.log(`  Demo login: ${DEV_DEMO_EMAIL} / ${DEV_DEMO_PASSWORD}`);
        console.log(`  Dev MCP token: ${DEV_MCP_TOKEN}`);
      }
    },
  );
}

main().catch(async (err) => {
  console.error("Failed to start Memonix server:", err);
  captureError(err, { tags: { phase: "startup" } });
  await flushMonitoring();
  process.exit(1);
});
