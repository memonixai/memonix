export interface TextChunk {
  chunkIndex: number;
  heading: string | null;
  content: string;
  tokenCount: number;
}

function estimateTokens(text: string): number {
  return Math.max(1, Math.ceil(text.length / 4));
}

/**
 * Heading-aware markdown/text chunker that preserves section titles for citations
 * and keeps chunks bounded (~800 chars with ~120 char overlap).
 */
export function chunkDocument(
  content: string,
  options?: { maxChars?: number; overlapChars?: number },
): TextChunk[] {
  const maxChars = options?.maxChars ?? 900;
  const overlapChars = options?.overlapChars ?? 120;
  const lines = content.replace(/\r\n/g, "\n").split("\n");

  const sections: Array<{ heading: string | null; body: string }> = [];
  let currentHeading: string | null = null;
  let buffer: string[] = [];

  const flushSection = () => {
    const body = buffer.join("\n").trim();
    if (body) {
      sections.push({ heading: currentHeading, body });
    }
    buffer = [];
  };

  for (const line of lines) {
    const headingMatch = line.match(/^#{1,4}\s+(.+)$/);
    if (headingMatch) {
      flushSection();
      currentHeading = headingMatch[1].trim();
      buffer.push(line);
    } else {
      buffer.push(line);
    }
  }
  flushSection();

  const chunks: TextChunk[] = [];
  let chunkIndex = 0;

  for (const section of sections) {
    if (section.body.length <= maxChars) {
      chunks.push({
        chunkIndex: chunkIndex++,
        heading: section.heading,
        content: section.body,
        tokenCount: estimateTokens(section.body),
      });
      continue;
    }

    const paragraphs = section.body.split(/\n{2,}/);
    let current = "";

    for (const para of paragraphs) {
      if ((current + "\n\n" + para).trim().length <= maxChars) {
        current = current ? `${current}\n\n${para}` : para;
      } else {
        if (current.trim()) {
          chunks.push({
            chunkIndex: chunkIndex++,
            heading: section.heading,
            content: current.trim(),
            tokenCount: estimateTokens(current),
          });
        }
        if (para.length > maxChars) {
          let start = 0;
          while (start < para.length) {
            const slice = para.slice(start, start + maxChars).trim();
            if (slice) {
              chunks.push({
                chunkIndex: chunkIndex++,
                heading: section.heading,
                content: slice,
                tokenCount: estimateTokens(slice),
              });
            }
            start += Math.max(1, maxChars - overlapChars);
          }
          current = "";
        } else {
          const tail = current.slice(-overlapChars).trim();
          current = tail ? `${tail}\n\n${para}` : para;
        }
      }
    }

    if (current.trim()) {
      chunks.push({
        chunkIndex: chunkIndex++,
        heading: section.heading,
        content: current.trim(),
        tokenCount: estimateTokens(current),
      });
    }
  }

  return chunks;
}
