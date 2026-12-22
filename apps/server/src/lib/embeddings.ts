import { config } from "../config.js";
import type { DbClient } from "../db/client.js";
import { recordUsageSafe } from "../edition.js";
import { estimateEmbeddingCostUsd, estimateTokens } from "./usageEstimates.js";
import { redactSecrets } from "./redactor.js";

export interface EmbedUsageContext {
  db: DbClient;
  orgId?: string | null;
  workspaceId?: string | null;
  userId?: string | null;
  tokenId?: string | null;
  op?: string;
}

export interface EmbedOptions {
  /** Throw on OpenAI API failure or missing key instead of falling back to local hashing. */
  strict?: boolean;
  /** Max retry attempts on transient 429/5xx/network errors (default: 2). */
  maxRetries?: number;
  /** Base delay in ms for exponential backoff retries (default: 500). */
  retryBaseMs?: number;
}

const DIMS = config.embeddingDims;
const MAX_INPUT_CHARS = 8000;
const MAX_BATCH_ITEMS = 64;
const MAX_BATCH_CHARS = 64_000;

let warnedMissingKey = false;

function fnv1a(str: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    hash ^= str.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/**
 * Deterministic, zero-cost 384-d feature-hashing embedding over word unigrams,
 * bigrams, and character trigrams. Provides fast cosine similarity locally
 * without external API keys, and can be swapped to OpenAI/WorkersAI via env.
 */
export function localEmbed(text: string): number[] {
  const vec = new Float32Array(DIMS);
  const normalized = text
    .toLowerCase()
    .replace(/[^a-z0-9_\-/\s]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  if (!normalized) {
    return Array.from(vec);
  }

  const tokens = normalized.split(" ").filter((t) => t.length > 1);
  const addFeature = (feat: string, weight: number) => {
    const h = fnv1a(feat);
    const idx = h % DIMS;
    const sign = (h & 1) === 0 ? 1 : -1;
    vec[idx] += sign * weight;
  };

  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    addFeature(`w:${tok}`, 2.0);
    if (i + 1 < tokens.length) {
      addFeature(`b:${tok}_${tokens[i + 1]}`, 1.5);
    }
    if (tok.length >= 4) {
      for (let j = 0; j <= tok.length - 3; j++) {
        addFeature(`c:${tok.slice(j, j + 3)}`, 0.35);
      }
    }
  }

  let norm = 0;
  for (let i = 0; i < DIMS; i++) {
    norm += vec[i] * vec[i];
  }
  norm = Math.sqrt(norm) || 1;
  const result = new Array<number>(DIMS);
  for (let i = 0; i < DIMS; i++) {
    result[i] = Number((vec[i] / norm).toFixed(6));
  }
  return result;
}

export function prepareTextForEmbedding(text: string): {
  text: string;
  redacted: boolean;
} {
  const redaction = redactSecrets(text);
  const sliced = redaction.text.slice(0, MAX_INPUT_CHARS);
  return {
    text: sliced.trim().length > 0 ? sliced : " ",
    redacted: redaction.redacted,
  };
}

function splitIntoBatches(items: string[]): string[][] {
  const batches: string[][] = [];
  let current: string[] = [];
  let currentChars = 0;

  for (const item of items) {
    if (
      current.length > 0 &&
      (current.length >= MAX_BATCH_ITEMS || currentChars + item.length > MAX_BATCH_CHARS)
    ) {
      batches.push(current);
      current = [];
      currentChars = 0;
    }
    current.push(item);
    currentChars += item.length;
  }
  if (current.length > 0) batches.push(current);
  return batches;
}

async function fetchOpenAiBatch(
  batch: string[],
  maxRetries: number,
  retryBaseMs: number,
): Promise<{ embeddings: number[][]; tokensIn: number }> {
  let lastError: Error | null = null;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      const resp = await fetch("https://api.openai.com/v1/embeddings", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${config.openaiApiKey}`,
        },
        body: JSON.stringify({
          model: config.embeddingModel,
          input: batch.length === 1 ? batch[0] : batch,
          dimensions: DIMS,
        }),
      });

      if (resp.ok) {
        const json = (await resp.json()) as {
          data?: Array<{ embedding: number[]; index?: number }>;
          usage?: { prompt_tokens?: number; total_tokens?: number };
        };
        const data = json.data ?? [];
        const sorted = [...data].sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
        if (
          sorted.length === batch.length &&
          sorted.every((item) => Array.isArray(item.embedding) && item.embedding.length === DIMS)
        ) {
          const tokensIn =
            json.usage?.prompt_tokens ??
            json.usage?.total_tokens ??
            batch.reduce((sum, item) => sum + estimateTokens(item), 0);
          return {
            embeddings: sorted.map((item) => item.embedding),
            tokensIn,
          };
        }
        lastError = new Error(
          `OpenAI embeddings response shape mismatch (expected ${batch.length}x${DIMS}, got ${sorted.length})`,
        );
      } else {
        const retryable = resp.status === 429 || resp.status >= 500;
        const bodyText = await resp.text().catch(() => "");
        lastError = new Error(
          `OpenAI embeddings HTTP ${resp.status}${bodyText ? `: ${bodyText.slice(0, 200)}` : ""}`,
        );
        if (!retryable) {
          throw lastError;
        }
      }
    } catch (err) {
      lastError = err instanceof Error ? err : new Error(String(err));
      // Non-retryable HTTP errors thrown above should abort immediately
      if (
        lastError.message.startsWith("OpenAI embeddings HTTP ") &&
        !lastError.message.startsWith("OpenAI embeddings HTTP 429") &&
        !lastError.message.startsWith("OpenAI embeddings HTTP 5")
      ) {
        throw lastError;
      }
    }

    if (attempt < maxRetries && retryBaseMs > 0) {
      await new Promise((r) => setTimeout(r, retryBaseMs * Math.pow(2, attempt)));
    }
  }

  throw lastError ?? new Error("OpenAI embeddings request failed");
}

export async function embedTexts(
  texts: string[],
  usage?: EmbedUsageContext,
  options?: EmbedOptions,
): Promise<number[][]> {
  if (texts.length === 0) return [];

  const startedAt = performance.now();
  const prepared = texts.map(prepareTextForEmbedding);
  const safeTexts = prepared.map((p) => p.text);
  const redactedCount = prepared.filter((p) => p.redacted).length;
  const inputBytes = safeTexts.reduce((sum, t) => sum + Buffer.byteLength(t, "utf8"), 0);

  if (config.embeddingProvider === "openai") {
    if (!config.openaiApiKey) {
      if (options?.strict) {
        throw new Error("EMBEDDING_PROVIDER=openai requires OPENAI_API_KEY");
      }
      if (!warnedMissingKey) {
        warnedMissingKey = true;
        console.warn(
          "[embeddings] EMBEDDING_PROVIDER=openai is set but OPENAI_API_KEY is empty; falling back to local embeddings",
        );
      }
    } else {
      const maxRetries = options?.maxRetries ?? 2;
      const retryBaseMs = options?.retryBaseMs ?? 500;
      try {
        const batches = splitIntoBatches(safeTexts);
        const allEmbeddings: number[][] = [];
        let totalTokensIn = 0;

        for (const batch of batches) {
          const res = await fetchOpenAiBatch(batch, maxRetries, retryBaseMs);
          allEmbeddings.push(...res.embeddings);
          totalTokensIn += res.tokensIn;
        }

        if (usage?.db) {
          await recordUsageSafe(usage.db, {
            orgId: usage.orgId,
            workspaceId: usage.workspaceId,
            userId: usage.userId,
            tokenId: usage.tokenId,
            op: usage.op ?? "embedding:text",
            category: "embedding",
            tokensIn: totalTokensIn,
            tokensOut: 0,
            bytes: inputBytes,
            estCost: estimateEmbeddingCostUsd("openai", config.embeddingModel, totalTokensIn),
            durationMs: performance.now() - startedAt,
            status: "ok",
            metadata: {
              provider: "openai",
              model: config.embeddingModel,
              batchSize: texts.length,
              redactedCount,
            },
          });
        }
        return allEmbeddings;
      } catch (err) {
        if (options?.strict) {
          throw err;
        }
        const msg = err instanceof Error ? err.message : String(err);
        console.warn(`[embeddings] OpenAI embedding failed, falling back to local: ${msg}`);
      }
    }
  }

  const embeddings = safeTexts.map((t) => localEmbed(t));
  if (usage?.db) {
    const tokensIn = safeTexts.reduce((sum, t) => sum + estimateTokens(t), 0);
    await recordUsageSafe(usage.db, {
      orgId: usage.orgId,
      workspaceId: usage.workspaceId,
      userId: usage.userId,
      tokenId: usage.tokenId,
      op: usage.op ?? "embedding:text",
      category: "embedding",
      tokensIn,
      tokensOut: 0,
      bytes: inputBytes,
      estCost: 0,
      durationMs: performance.now() - startedAt,
      status: "ok",
      metadata: {
        provider: "local",
        model: "feature-hash-384",
        batchSize: texts.length,
        redactedCount,
      },
    });
  }
  return embeddings;
}

export async function embedText(
  text: string,
  usage?: EmbedUsageContext,
  options?: EmbedOptions,
): Promise<number[]> {
  const [emb] = await embedTexts([text], usage, options);
  return emb;
}

export function toPgVectorLiteral(vec: number[]): string {
  return `[${vec.join(",")}]`;
}
