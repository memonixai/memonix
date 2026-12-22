import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { config } from "../config.js";
import { embedTexts, toPgVectorLiteral } from "../lib/embeddings.js";
import { type DbClient, getDb } from "./client.js";
import { runMigrations } from "./schema.js";

export interface ReembedOptions {
  dryRun?: boolean;
  batchSize?: number;
  orgId?: string;
  onlyMissing?: boolean;
  allowLocal?: boolean;
  onProgress?: (info: { processed: number; total: number }) => void;
}

export interface ReembedResult {
  dryRun: boolean;
  provider: string;
  model: string;
  chunks: {
    total: number;
    updated: number;
  };
  durationMs: number;
}

interface ChunkRowItem {
  id: string;
  orgId: string;
  workspaceId: string | null;
  text: string;
}

/**
 * Backfill / re-embed existing RAG document_chunks using the configured embedding
 * provider (OpenAI text-embedding-3-small in SaaS prod). Memories, sessions, and
 * skills use FTS/local search only and are not sent to OpenAI.
 *
 * Refuses to run with local hashing unless `allowLocal: true` is explicitly set,
 * and runs in strict mode so OpenAI failures abort rather than mixing vector spaces.
 */
export async function reembedAll(
  db: DbClient,
  options: ReembedOptions = {},
): Promise<ReembedResult> {
  const startedAt = performance.now();
  const dryRun = options.dryRun ?? false;
  const allowLocal = options.allowLocal ?? false;
  const onlyMissing = options.onlyMissing ?? false;
  const batchSize = Math.min(Math.max(Math.floor(options.batchSize ?? 32), 1), 64);

  if (!allowLocal) {
    if (config.embeddingProvider !== "openai") {
      throw new Error(
        `Refusing to backfill with EMBEDDING_PROVIDER=${config.embeddingProvider}. Set EMBEDDING_PROVIDER=openai and OPENAI_API_KEY (or pass --allow-local).`,
      );
    }
    if (!config.openaiApiKey) {
      throw new Error("EMBEDDING_PROVIDER=openai requires OPENAI_API_KEY to run backfill.");
    }
  }

  const strict = !allowLocal;
  const clauses: string[] = [];
  const params: unknown[] = [];
  if (options.orgId) {
    params.push(options.orgId);
    clauses.push(`c.org_id = $${params.length}`);
  }
  if (onlyMissing) {
    clauses.push(`c.embedding IS NULL`);
  }
  const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";

  const res = await db.query<{
    id: string;
    org_id: string;
    workspace_id: string | null;
    title: string;
    heading: string | null;
    content: string;
  }>(
    `SELECT c.id, c.org_id, c.workspace_id, d.title, c.heading, c.content
     FROM document_chunks c
     JOIN documents d ON d.id = c.document_id
     ${whereSql}
     ORDER BY c.created_at ASC, c.id ASC`,
    params,
  );

  const rows: ChunkRowItem[] = res.rows.map((r) => ({
    id: r.id,
    orgId: r.org_id,
    workspaceId: r.workspace_id,
    text: `${r.title}\n${r.heading ?? ""}\n${r.content}`,
  }));

  const total = rows.length;
  let updated = 0;

  if (total > 0 && dryRun) {
    options.onProgress?.({ processed: total, total });
  } else if (total > 0) {
    // Group by (orgId, workspaceId) so usage_ledger records accurate tenant attribution
    const groups = new Map<string, ChunkRowItem[]>();
    for (const row of rows) {
      const key = `${row.orgId}::${row.workspaceId ?? ""}`;
      const list = groups.get(key);
      if (list) list.push(row);
      else groups.set(key, [row]);
    }

    for (const groupRows of groups.values()) {
      const { orgId, workspaceId } = groupRows[0];
      for (let i = 0; i < groupRows.length; i += batchSize) {
        const slice = groupRows.slice(i, i + batchSize);
        const embeddings = await embedTexts(
          slice.map((r) => r.text),
          {
            db,
            orgId,
            workspaceId,
            op: "embedding:backfill_chunks",
          },
          { strict },
        );

        for (let j = 0; j < slice.length; j++) {
          await db.query(`UPDATE document_chunks SET embedding = $1::vector WHERE id = $2`, [
            toPgVectorLiteral(embeddings[j]),
            slice[j].id,
          ]);
          updated++;
        }
        options.onProgress?.({ processed: updated, total });
      }
    }
  }

  return {
    dryRun,
    provider: config.embeddingProvider,
    model: config.embeddingProvider === "openai" ? config.embeddingModel : "feature-hash-384",
    chunks: { total, updated },
    durationMs: Math.round(performance.now() - startedAt),
  };
}

function parseCliArgs(argv: string[]): ReembedOptions {
  const opts: ReembedOptions = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--dry-run") {
      opts.dryRun = true;
    } else if (a === "--only-missing") {
      opts.onlyMissing = true;
    } else if (a === "--allow-local") {
      opts.allowLocal = true;
    } else if (a === "--org" && argv[i + 1]) {
      opts.orgId = argv[++i];
    } else if (a === "--batch-size" && argv[i + 1]) {
      opts.batchSize = Number(argv[++i]);
    }
  }
  return opts;
}

const isMain =
  process.argv[1] && resolve(fileURLToPath(import.meta.url)) === resolve(process.argv[1]);

if (isMain) {
  (async () => {
    const opts = parseCliArgs(process.argv.slice(2));
    const db = await getDb();
    await runMigrations(db);
    const res = await reembedAll(db, {
      ...opts,
      onProgress: ({ processed, total }) => {
        console.log(`[reembed] chunks: ${processed}/${total}`);
      },
    });
    console.log(
      `[reembed] done (${res.dryRun ? "dry-run" : "applied"}) provider=${res.provider} model=${res.model} ` +
        `chunks=${res.chunks.updated}/${res.chunks.total} in ${res.durationMs}ms`,
    );
    await db.close();
  })().catch((err) => {
    console.error("[reembed] failed:", err);
    process.exit(1);
  });
}
