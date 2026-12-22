/**
 * Server-side text extraction for uploaded RAG files (MNX-092).
 *
 * Supported: .md/.markdown, .txt, .html/.htm, .pdf, .epub, .docx.
 * The file type is sniffed from its bytes (magic numbers, zip contents), and the
 * extension must agree with what was sniffed. Zip containers (EPUB, DOCX) are read
 * with yauzl, which checks each entry's real size against its declared size, so a
 * zip bomb can't inflate past the declared totals we cap here.
 */
import yauzl from "yauzl";

export class FileExtractError extends Error {
  readonly status: 400 | 413 | 415 | 422;

  constructor(message: string, status: 400 | 413 | 415 | 422 = 422) {
    super(message);
    this.name = "FileExtractError";
    this.status = status;
  }
}

export type UploadKind = "markdown" | "text" | "html" | "pdf" | "epub" | "docx";

export const EXTRACT_LIMITS = {
  /** Max pages read from a PDF. */
  maxPdfPages: 2000,
  /** Max entries in a zip container (EPUB/DOCX). */
  maxZipEntries: 5000,
  /** Max declared uncompressed size of all zip entries together. */
  maxZipUncompressedBytes: 200 * 1024 * 1024,
  /** Max uncompressed size of one zip entry we read. */
  maxZipEntryBytes: 50 * 1024 * 1024,
  /** Max compression ratio of an entry larger than 1 MB (zip-bomb guard). */
  maxCompressionRatio: 100,
  /** Max characters of extracted text (about 2,000 book pages). */
  maxExtractedChars: 8 * 1024 * 1024,
} as const;

export const UPLOAD_MIME: Record<UploadKind, string> = {
  markdown: "text/markdown",
  text: "text/plain",
  html: "text/html",
  pdf: "application/pdf",
  epub: "application/epub+zip",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
};

const EXTENSION_KIND: Record<string, UploadKind> = {
  md: "markdown",
  markdown: "markdown",
  mdx: "markdown",
  txt: "text",
  text: "text",
  html: "html",
  htm: "html",
  xhtml: "html",
  pdf: "pdf",
  epub: "epub",
  docx: "docx",
};

export const SUPPORTED_UPLOAD_EXTENSIONS = Object.keys(EXTENSION_KIND);

export interface ExtractedSection {
  heading: string | null;
  text: string;
}

export interface ExtractedFile {
  kind: UploadKind;
  mimeType: string;
  /** Title found inside the file (PDF metadata, EPUB dc:title, HTML <title>, first # heading). */
  title: string | null;
  /** Sections in reading order (PDF pages, EPUB chapters, or one section). */
  sections: ExtractedSection[];
  pageCount?: number;
}

function extensionOf(filename: string): string {
  const m = filename.toLowerCase().match(/\.([a-z0-9]+)$/);
  return m ? m[1] : "";
}

function startsWith(buf: Uint8Array, sig: number[]): boolean {
  if (buf.length < sig.length) return false;
  return sig.every((b, i) => buf[i] === b);
}

const PDF_SIG = [0x25, 0x50, 0x44, 0x46, 0x2d]; // %PDF-
const ZIP_SIG = [0x50, 0x4b, 0x03, 0x04]; // PK\3\4

export function isZip(buf: Uint8Array): boolean {
  return startsWith(buf, ZIP_SIG);
}

function decodeUtf8Text(buf: Uint8Array): string {
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(buf);
  } catch {
    throw new FileExtractError("File is not valid UTF-8 text.", 415);
  }
  if (text.includes("\u0000")) throw new FileExtractError("File looks binary, not text.", 415);
  return text.replace(/^﻿/, "");
}

// ── HTML → text ─────────────────────────────────────────────────────────────

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  mdash: "—",
  ndash: "–",
  hellip: "…",
  lsquo: "‘",
  rsquo: "’",
  ldquo: "“",
  rdquo: "”",
  copy: "©",
  reg: "®",
  trade: "™",
  bull: "•",
};

export function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z]+);/gi, (match, ent: string) => {
    if (ent[0] === "#") {
      const code = ent[1] === "x" || ent[1] === "X" ? parseInt(ent.slice(2), 16) : parseInt(ent.slice(1), 10);
      if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff) return "";
      try {
        return String.fromCodePoint(code);
      } catch {
        return "";
      }
    }
    return NAMED_ENTITIES[ent.toLowerCase()] ?? match;
  });
}

/** Converts HTML/XHTML to markdown-ish text: headings become `#` lines so the chunker keeps them. */
export function htmlToText(html: string): { title: string | null; text: string } {
  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const title = titleMatch ? decodeEntities(titleMatch[1].replace(/<[^>]+>/g, "")).trim() || null : null;
  let s = html
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(script|style|head|noscript|svg|template)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, " ");
  s = s.replace(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1\s*>/gi, (_m, level: string, inner: string) => {
    const heading = inner.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
    return heading ? `\n\n${"#".repeat(Math.min(Number(level), 4))} ${heading}\n\n` : "\n";
  });
  s = s
    .replace(/<li\b[^>]*>/gi, "\n- ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|section|article|blockquote|pre|tr|li|ul|ol|table|header|footer|aside|figure|dd|dt)\s*>/gi, "\n\n")
    .replace(/<(td|th)\b[^>]*>/gi, " | ")
    .replace(/<[^>]+>/g, "");
  s = decodeEntities(s)
    .replace(/[ \t\f\v ]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return { title, text: s };
}

function firstMarkdownHeading(text: string): string | null {
  const m = text.match(/^#\s+(.+)$/m);
  return m ? m[1].trim().slice(0, 200) : null;
}

// ── Zip (EPUB, DOCX) ─────────────────────────────────────────────────────────

interface ZipEntryInfo {
  name: string;
  compressedSize: number;
  uncompressedSize: number;
  entry: yauzl.Entry;
}

/** Zip reader with zip-bomb guards; also used for skill archives (services/skillUpload.ts). */
export class SafeZip {
  private constructor(
    private readonly zip: yauzl.ZipFile,
    readonly entries: Map<string, ZipEntryInfo>,
  ) {}

  static async open(buf: Buffer): Promise<SafeZip> {
    const zip = await new Promise<yauzl.ZipFile>((resolve, reject) => {
      yauzl.fromBuffer(buf, { lazyEntries: true, autoClose: false, validateEntrySizes: true }, (err, z) =>
        err || !z ? reject(err ?? new Error("zip open failed")) : resolve(z),
      );
    }).catch(() => {
      throw new FileExtractError("File is not a readable zip container.", 415);
    });
    if (zip.entryCount > EXTRACT_LIMITS.maxZipEntries) {
      zip.close();
      throw new FileExtractError(`Archive has too many entries (${zip.entryCount}).`, 413);
    }
    const entries = new Map<string, ZipEntryInfo>();
    let totalUncompressed = 0;
    await new Promise<void>((resolve, reject) => {
      zip.on("entry", (entry: yauzl.Entry) => {
        totalUncompressed += entry.uncompressedSize;
        if (totalUncompressed > EXTRACT_LIMITS.maxZipUncompressedBytes) {
          reject(new FileExtractError("Archive expands beyond the allowed size (possible zip bomb).", 413));
          return;
        }
        entries.set(entry.fileName, {
          name: entry.fileName,
          compressedSize: entry.compressedSize,
          uncompressedSize: entry.uncompressedSize,
          entry,
        });
        zip.readEntry();
      });
      zip.on("end", () => resolve());
      zip.on("error", () => reject(new FileExtractError("Archive is corrupt.", 422)));
      zip.readEntry();
    }).catch((err) => {
      zip.close();
      throw err;
    });
    return new SafeZip(zip, entries);
  }

  has(name: string): boolean {
    return this.entries.has(name);
  }

  async readText(name: string): Promise<string> {
    return (await this.readBytes(name)).toString("utf8").replace(/^\uFEFF/, "");
  }

  async readBytes(name: string): Promise<Buffer> {
    const info = this.entries.get(name);
    if (!info) throw new FileExtractError(`Archive is missing ${name}.`, 422);
    if (info.uncompressedSize > EXTRACT_LIMITS.maxZipEntryBytes) {
      throw new FileExtractError(`Archive entry ${name} is too large.`, 413);
    }
    if (
      info.uncompressedSize > 1024 * 1024 &&
      info.uncompressedSize / Math.max(1, info.compressedSize) > EXTRACT_LIMITS.maxCompressionRatio
    ) {
      throw new FileExtractError("Archive entry is compressed suspiciously well (possible zip bomb).", 413);
    }
    return new Promise<Buffer>((resolve, reject) => {
      this.zip.openReadStream(info.entry, (err, stream) => {
        if (err || !stream) {
          reject(new FileExtractError(`Archive entry ${name} can't be read.`, 422));
          return;
        }
        const parts: Buffer[] = [];
        let size = 0;
        stream.on("data", (chunk: Buffer) => {
          size += chunk.length;
          if (size > EXTRACT_LIMITS.maxZipEntryBytes) {
            stream.destroy();
            reject(new FileExtractError(`Archive entry ${name} is too large.`, 413));
            return;
          }
          parts.push(chunk);
        });
        stream.on("end", () => resolve(Buffer.concat(parts)));
        // yauzl emits an error when the real size differs from the declared size.
        stream.on("error", () => reject(new FileExtractError(`Archive entry ${name} is corrupt or lies about its size.`, 422)));
      });
    });
  }

  close(): void {
    this.zip.close();
  }
}

function resolveZipPath(baseFile: string, href: string): string {
  const clean = decodeURIComponent(href.split("#")[0]);
  const parts = baseFile.split("/").slice(0, -1);
  for (const seg of clean.split("/")) {
    if (seg === "..") parts.pop();
    else if (seg && seg !== ".") parts.push(seg);
  }
  return parts.join("/");
}

function attr(tag: string, name: string): string | null {
  const m = tag.match(new RegExp(`\\b${name}\\s*=\\s*("([^"]*)"|'([^']*)')`, "i"));
  return m ? (m[2] ?? m[3] ?? null) : null;
}

async function extractEpub(zip: SafeZip): Promise<ExtractedFile> {
  const container = await zip.readText("META-INF/container.xml");
  const rootTag = container.match(/<rootfile\b[^>]*>/i)?.[0];
  const opfPath = rootTag ? attr(rootTag, "full-path") : null;
  if (!opfPath) throw new FileExtractError("EPUB has no package document.", 422);
  const opf = await zip.readText(opfPath);
  const titleRaw = opf.match(/<dc:title[^>]*>([\s\S]*?)<\/dc:title>/i)?.[1];
  const title = titleRaw ? decodeEntities(titleRaw.replace(/<[^>]+>/g, "")).trim() || null : null;

  const manifest = new Map<string, { href: string; type: string }>();
  for (const tag of opf.match(/<item\b[^>]*>/gi) ?? []) {
    const id = attr(tag, "id");
    const href = attr(tag, "href");
    if (id && href) manifest.set(id, { href, type: attr(tag, "media-type") ?? "" });
  }
  const spine = (opf.match(/<itemref\b[^>]*>/gi) ?? [])
    .map((tag) => attr(tag, "idref"))
    .filter((id): id is string => !!id);

  const sections: ExtractedSection[] = [];
  let total = 0;
  for (const id of spine) {
    const item = manifest.get(id);
    if (!item || !/html|xml/i.test(item.type)) continue;
    const path = resolveZipPath(opfPath, item.href);
    if (!zip.has(path)) continue;
    const { title: chapterTitle, text } = htmlToText(await zip.readText(path));
    if (!text) continue;
    total += text.length;
    if (total > EXTRACT_LIMITS.maxExtractedChars) {
      throw new FileExtractError("Book has more text than one upload allows.", 413);
    }
    sections.push({ heading: firstMarkdownHeading(text) ?? chapterTitle, text });
  }
  return { kind: "epub", mimeType: UPLOAD_MIME.epub, title, sections };
}

async function extractDocx(zip: SafeZip): Promise<ExtractedFile> {
  const xml = await zip.readText("word/document.xml");
  let title: string | null = null;
  if (zip.has("docProps/core.xml")) {
    const core = await zip.readText("docProps/core.xml");
    const t = core.match(/<dc:title[^>]*>([\s\S]*?)<\/dc:title>/i)?.[1];
    title = t ? decodeEntities(t).trim() || null : null;
  }
  const lines: string[] = [];
  for (const para of xml.match(/<w:p\b[\s\S]*?<\/w:p>/g) ?? []) {
    const style = para.match(/<w:pStyle\b[^>]*w:val="([^"]+)"/)?.[1] ?? "";
    const text = decodeEntities(
      (para.match(/<w:t\b[^>]*>[^<]*<\/w:t>|<w:tab\/>|<w:br\/>/g) ?? [])
        .map((run) => (run.startsWith("<w:tab") ? "\t" : run.startsWith("<w:br") ? "\n" : run.replace(/<[^>]+>/g, "")))
        .join(""),
    ).trim();
    if (!text) continue;
    const level = style.match(/^(?:Heading|heading)\s?([1-6])$/)?.[1] ?? (/^Title$/i.test(style) ? "1" : null);
    lines.push(level ? `${"#".repeat(Math.min(Number(level), 4))} ${text}` : text);
  }
  const text = lines.join("\n\n");
  if (text.length > EXTRACT_LIMITS.maxExtractedChars) {
    throw new FileExtractError("Document has more text than one upload allows.", 413);
  }
  return {
    kind: "docx",
    mimeType: UPLOAD_MIME.docx,
    title: title ?? firstMarkdownHeading(text),
    sections: text ? [{ heading: null, text }] : [],
  };
}

// ── PDF ──────────────────────────────────────────────────────────────────────

async function extractPdf(buf: Uint8Array): Promise<ExtractedFile> {
  const { getDocumentProxy } = await import("unpdf");
  let pdf: Awaited<ReturnType<typeof getDocumentProxy>>;
  try {
    // Copy: pdf.js may transfer (detach) the buffer it's given.
    pdf = await getDocumentProxy(new Uint8Array(buf));
  } catch {
    throw new FileExtractError("PDF can't be opened (corrupt or encrypted).", 422);
  }
  try {
    if (pdf.numPages > EXTRACT_LIMITS.maxPdfPages) {
      throw new FileExtractError(
        `PDF has ${pdf.numPages} pages; the maximum is ${EXTRACT_LIMITS.maxPdfPages}.`,
        413,
      );
    }
    let title: string | null = null;
    try {
      const meta = await pdf.getMetadata();
      const t = (meta.info as { Title?: unknown } | undefined)?.Title;
      title = typeof t === "string" && t.trim() ? t.trim().slice(0, 200) : null;
    } catch {
      /* metadata is optional */
    }
    const sections: ExtractedSection[] = [];
    let total = 0;
    for (let i = 1; i <= pdf.numPages; i++) {
      const page = await pdf.getPage(i);
      const content = await page.getTextContent();
      let text = "";
      for (const item of content.items as Array<{ str?: string; hasEOL?: boolean }>) {
        if (typeof item.str !== "string") continue;
        text += item.str + (item.hasEOL ? "\n" : "");
      }
      page.cleanup();
      text = text.replace(/[ \t]+/g, " ").replace(/ *\n */g, "\n").replace(/\n{3,}/g, "\n\n").trim();
      total += text.length;
      if (total > EXTRACT_LIMITS.maxExtractedChars) {
        throw new FileExtractError("PDF has more text than one upload allows.", 413);
      }
      if (text) sections.push({ heading: `Page ${i}`, text });
    }
    return { kind: "pdf", mimeType: UPLOAD_MIME.pdf, title, sections, pageCount: pdf.numPages };
  } finally {
    await (pdf as unknown as { destroy?: () => Promise<void> }).destroy?.().catch(() => undefined);
  }
}

// ── Entry point ──────────────────────────────────────────────────────────────

/**
 * Sniffs the file type from its bytes, checks it against the extension, and
 * returns its text in reading order.
 */
export async function extractUploadedFile(filename: string, bytes: Uint8Array): Promise<ExtractedFile> {
  const ext = extensionOf(filename);
  const declared = EXTENSION_KIND[ext];
  if (!declared) {
    throw new FileExtractError(
      `Unsupported file type ".${ext || "?"}". Supported: ${SUPPORTED_UPLOAD_EXTENSIONS.map((e) => "." + e).join(", ")}.`,
      415,
    );
  }
  if (bytes.length === 0) throw new FileExtractError("File is empty.", 400);

  if (startsWith(bytes, PDF_SIG)) {
    if (declared !== "pdf") throw new FileExtractError(`File content is a PDF but its name ends in .${ext}.`, 415);
    return extractPdf(bytes);
  }
  if (declared === "pdf") throw new FileExtractError("File is named .pdf but isn't a PDF.", 415);

  if (startsWith(bytes, ZIP_SIG)) {
    if (declared !== "epub" && declared !== "docx") {
      throw new FileExtractError(`File content is a zip archive but its name ends in .${ext}.`, 415);
    }
    const zip = await SafeZip.open(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength));
    try {
      const isEpub =
        zip.has("META-INF/container.xml") &&
        (!zip.has("mimetype") || (await zip.readText("mimetype")).trim() === "application/epub+zip");
      const isDocx = zip.has("word/document.xml") && zip.has("[Content_Types].xml");
      if (declared === "epub") {
        if (!isEpub) throw new FileExtractError("File is named .epub but isn't an EPUB book.", 415);
        return await extractEpub(zip);
      }
      if (!isDocx) throw new FileExtractError("File is named .docx but isn't a Word document.", 415);
      return await extractDocx(zip);
    } finally {
      zip.close();
    }
  }
  if (declared === "epub" || declared === "docx") {
    throw new FileExtractError(`File is named .${ext} but isn't a zip container.`, 415);
  }

  const raw = decodeUtf8Text(bytes);
  if (raw.length > EXTRACT_LIMITS.maxExtractedChars) {
    throw new FileExtractError("File has more text than one upload allows.", 413);
  }
  if (declared === "html") {
    const { title, text } = htmlToText(raw);
    return { kind: "html", mimeType: UPLOAD_MIME.html, title, sections: text ? [{ heading: null, text }] : [] };
  }
  const text = raw.replace(/\r\n/g, "\n").trim();
  return {
    kind: declared,
    mimeType: UPLOAD_MIME[declared],
    title: declared === "markdown" ? firstMarkdownHeading(text) : null,
    sections: text ? [{ heading: null, text }] : [],
  };
}

/**
 * Joins sections into parts small enough for one document each. Sections are
 * never split unless one alone is larger than `maxPartChars` (then it's split
 * on paragraph, then line, boundaries).
 */
export function splitIntoParts(sections: ExtractedSection[], maxPartChars: number): string[] {
  const pieces: string[] = [];
  for (const section of sections) {
    const body = section.heading && !section.text.startsWith("#") ? `## ${section.heading}\n\n${section.text}` : section.text;
    if (body.length <= maxPartChars) {
      pieces.push(body);
      continue;
    }
    let buf = "";
    for (const para of body.split(/\n{2,}/)) {
      const bits = para.length > maxPartChars ? para.match(new RegExp(`[\\s\\S]{1,${maxPartChars}}`, "g")) ?? [] : [para];
      for (const bit of bits) {
        if (buf && buf.length + bit.length + 2 > maxPartChars) {
          pieces.push(buf);
          buf = "";
        }
        buf = buf ? `${buf}\n\n${bit}` : bit;
      }
    }
    if (buf) pieces.push(buf);
  }
  const parts: string[] = [];
  let current = "";
  for (const piece of pieces) {
    if (current && current.length + piece.length + 2 > maxPartChars) {
      parts.push(current);
      current = "";
    }
    current = current ? `${current}\n\n${piece}` : piece;
  }
  if (current) parts.push(current);
  return parts;
}
