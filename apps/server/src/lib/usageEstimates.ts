// Token and cost estimates for usage metering (MNX-083: core, pure functions).

/**
 * Rough token count estimate (~4 UTF-16 code units per token) when the provider
 * does not return an exact token count.
 */
export function estimateTokens(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  return Math.max(1, Math.ceil(trimmed.length / 4));
}

/**
 * Estimates USD cost for an embedding call based on provider and model.
 * OpenAI `text-embedding-3-small`: $0.02 / 1M tokens.
 * OpenAI `text-embedding-3-large`: $0.13 / 1M tokens.
 * Local feature-hashing: $0.
 */
export function estimateEmbeddingCostUsd(
  provider: string,
  model: string,
  tokensIn: number,
): number {
  if (tokensIn <= 0 || provider !== "openai") return 0;
  const normalized = model.toLowerCase();
  let perMillion = 0.02;
  if (normalized.includes("3-large")) {
    perMillion = 0.13;
  } else if (normalized.includes("ada-002")) {
    perMillion = 0.1;
  }
  return Number(((tokensIn / 1_000_000) * perMillion).toFixed(8));
}

/**
 * Estimates USD cost for an LLM distill/summarize call.
 * Heuristic/local extractors cost $0.
 */
export function estimateLlmCostUsd(
  model: string,
  tokensIn: number,
  tokensOut: number,
): number {
  const normalized = model.toLowerCase();
  if (!normalized || normalized === "heuristic" || normalized === "local" || normalized === "none") {
    return 0;
  }
  let inPerMillion = 0;
  let outPerMillion = 0;
  if (normalized.includes("gpt-4o-mini")) {
    inPerMillion = 0.15;
    outPerMillion = 0.6;
  } else if (normalized.includes("gpt-4o")) {
    inPerMillion = 2.5;
    outPerMillion = 10.0;
  } else if (normalized.includes("haiku")) {
    inPerMillion = 0.8;
    outPerMillion = 4.0;
  }
  const cost = (Math.max(0, tokensIn) / 1_000_000) * inPerMillion +
    (Math.max(0, tokensOut) / 1_000_000) * outPerMillion;
  return Number(cost.toFixed(8));
}
