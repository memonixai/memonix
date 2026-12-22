import { crc32, deflateRawSync } from "node:zlib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "./app.js";
import { createDbClient, type DbClient } from "./db/client.js";
import { runMigrations } from "./db/schema.js";
import { DEV_MCP_TOKEN, ensureSeedData } from "./db/seed.js";
import { extractUploadedFile, htmlToText, splitIntoParts } from "./lib/fileExtract.js";
import { INPUT_LIMITS } from "./lib/inputLimits.js";

// ── Fixture builders ─────────────────────────────────────────────────────────

interface ZipFileSpec {
  name: string;
  data: Buffer | string;
  store?: boolean;
  /** Lie about the uncompressed size in the headers. */
  declaredSize?: number;
}

function makeZip(files: ZipFileSpec[]): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const f of files) {
    const raw = Buffer.isBuffer(f.data) ? f.data : Buffer.from(f.data, "utf8");
    const body = f.store ? raw : deflateRawSync(raw);
    const method = f.store ? 0 : 8;
    const crc = crc32(raw) >>> 0;
    const size = f.declaredSize ?? raw.length;
    const name = Buffer.from(f.name, "utf8");
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(0, 10);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(size, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    locals.push(local, name, body);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(0, 12);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(body.length, 20);
    central.writeUInt32LE(size, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, name);
    offset += local.length + name.length + body.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}

function makeDocx(paragraphs: Array<{ style?: string; text: string }>, title?: string): Buffer {
  const esc = (t: string) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;");
  const body = paragraphs
    .map(
      (p) =>
        `<w:p>${p.style ? `<w:pPr><w:pStyle w:val="${p.style}"/></w:pPr>` : ""}<w:r><w:t xml:space="preserve">${esc(p.text)}</w:t></w:r></w:p>`,
    )
    .join("");
  return makeZip([
    { name: "[Content_Types].xml", data: '<?xml version="1.0"?><Types/>' },
    {
      name: "word/document.xml",
      data: `<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`,
    },
    ...(title
      ? [{ name: "docProps/core.xml", data: `<cp:coreProperties xmlns:dc="x"><dc:title>${esc(title)}</dc:title></cp:coreProperties>` }]
      : []),
  ]);
}

function makeEpub(title: string, chapters: Array<{ title: string; body: string }>): Buffer {
  const items = chapters.map((_, i) => `<item id="c${i}" href="text/ch${i}.xhtml" media-type="application/xhtml+xml"/>`).join("");
  const spine = chapters.map((_, i) => `<itemref idref="c${i}"/>`).join("");
  return makeZip([
    { name: "mimetype", data: "application/epub+zip", store: true },
    {
      name: "META-INF/container.xml",
      data: '<?xml version="1.0"?><container><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>',
    },
    {
      name: "OEBPS/content.opf",
      data: `<?xml version="1.0"?><package><metadata><dc:title>${title}</dc:title></metadata><manifest>${items}</manifest><spine>${spine}</spine></package>`,
    },
    ...chapters.map((ch, i) => ({
      name: `OEBPS/text/ch${i}.xhtml`,
      data: `<html><head><title>${ch.title}</title><style>p{}</style></head><body><h1>${ch.title}</h1><p>${ch.body}</p><script>alert(1)</script></body></html>`,
    })),
  ]);
}

/** A valid PDF with one line of text per page (Helvetica, no embedded font). */
function makePdf(pageTexts: string[]): Buffer {
  const objects: string[] = [];
  const n = pageTexts.length;
  // 1: catalog, 2: pages, 3: font, then per page: page obj + content obj.
  const pageIds = pageTexts.map((_, i) => 4 + i * 2);
  objects[1] = `<< /Type /Catalog /Pages 2 0 R >>`;
  objects[2] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${n} >>`;
  objects[3] = `<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>`;
  pageTexts.forEach((text, i) => {
    const pageId = pageIds[i];
    // Wrap at ~80 characters per line, like a real page.
    const lines = text.match(/.{1,80}(\s|$)/g) ?? [text];
    const ops = lines.map((l) => `(${l.trim().replace(/([()\\])/g, "\\$1")}) '`).join(" ");
    const stream = `BT /F1 10 Tf 12 TL 54 760 Td ${ops} ET`;
    objects[pageId] =
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${pageId + 1} 0 R >>`;
    objects[pageId + 1] = `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`;
  });
  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  for (let id = 1; id < objects.length; id++) {
    offsets[id] = Buffer.byteLength(out, "latin1");
    out += `${id} 0 obj\n${objects[id]}\nendobj\n`;
  }
  const xref = Buffer.byteLength(out, "latin1");
  out += `xref\n0 ${objects.length}\n0000000000 65535 f \n`;
  for (let id = 1; id < objects.length; id++) out += `${String(offsets[id]).padStart(10, "0")} 00000 n \n`;
  out += `trailer\n<< /Size ${objects.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}

const WORDS = "alpha bravo charlie delta echo foxtrot golf hotel india juliet kilo lima mike november oscar papa".split(" ");
function pageText(i: number): string {
  // ~1,500 characters per page, like a dense book page.
  const words: string[] = [];
  for (let w = 0; w < 230; w++) words.push(WORDS[(i * 7 + w) % WORDS.length]);
  return `Page ${i + 1} chapter text ${words.join(" ")}`;
}

// ── Unit tests: extraction ───────────────────────────────────────────────────

describe("MNX-092 file extraction", () => {
  it("extracts PDF text per page", async () => {
    const pdf = makePdf(["Hello zebra world", "Second page about quokkas"]);
    const out = await extractUploadedFile("book.pdf", pdf);
    expect(out.kind).toBe("pdf");
    expect(out.pageCount).toBe(2);
    expect(out.sections.map((s) => s.heading)).toEqual(["Page 1", "Page 2"]);
    expect(out.sections[1].text).toContain("quokkas");
  });

  it("extracts DOCX paragraphs and headings", async () => {
    const docx = makeDocx(
      [
        { style: "Heading1", text: "Setup guide" },
        { text: "Install the agent & run it." },
      ],
      "Ops manual",
    );
    const out = await extractUploadedFile("manual.docx", docx);
    expect(out.title).toBe("Ops manual");
    expect(out.sections[0].text).toBe("# Setup guide\n\nInstall the agent & run it.");
  });

  it("extracts EPUB chapters in spine order, dropping scripts and styles", async () => {
    const epub = makeEpub("The Book", [
      { title: "One", body: "First chapter &amp; more." },
      { title: "Two", body: "Second chapter." },
    ]);
    const out = await extractUploadedFile("book.epub", epub);
    expect(out.title).toBe("The Book");
    expect(out.sections.map((s) => s.heading)).toEqual(["One", "Two"]);
    expect(out.sections[0].text).toContain("First chapter & more.");
    expect(out.sections[0].text).not.toContain("alert");
  });

  it("converts HTML to markdown-ish text", () => {
    const { title, text } = htmlToText(
      "<html><head><title>T &amp; C</title></head><body><h2>Intro</h2><p>a<br>b</p><ul><li>x</li></ul></body></html>",
    );
    expect(title).toBe("T & C");
    expect(text).toBe("## Intro\n\na\nb\n\n- x");
  });

  it("rejects unsupported extensions and mismatched content (MIME sniffing)", async () => {
    await expect(extractUploadedFile("x.exe", Buffer.from("MZ"))).rejects.toMatchObject({ status: 415 });
    await expect(extractUploadedFile("x.pdf", Buffer.from("just text, not a pdf"))).rejects.toMatchObject({ status: 415 });
    await expect(extractUploadedFile("x.txt", makePdf(["hi"]))).rejects.toMatchObject({ status: 415 });
    await expect(extractUploadedFile("x.md", makeDocx([{ text: "hi" }]))).rejects.toMatchObject({ status: 415 });
    await expect(extractUploadedFile("x.docx", makeEpub("b", [{ title: "c", body: "d" }]))).rejects.toMatchObject({ status: 415 });
    await expect(extractUploadedFile("x.txt", Buffer.from([0x68, 0x00, 0x69]))).rejects.toMatchObject({ status: 415 });
    await expect(extractUploadedFile("x.txt", Buffer.from([0xff, 0xfe, 0xfd]))).rejects.toMatchObject({ status: 415 });
  });

  it("rejects zip bombs: high compression ratio, lying sizes, huge declared totals", async () => {
    const zeros = Buffer.alloc(20 * 1024 * 1024);
    const ratioBomb = makeZip([
      { name: "[Content_Types].xml", data: "<Types/>" },
      { name: "word/document.xml", data: zeros },
    ]);
    expect(ratioBomb.length).toBeLessThan(100 * 1024);
    await expect(extractUploadedFile("bomb.docx", ratioBomb)).rejects.toMatchObject({ status: 413 });

    const liar = makeZip([
      { name: "[Content_Types].xml", data: "<Types/>" },
      { name: "word/document.xml", data: Buffer.alloc(512 * 1024, 0x61), declaredSize: 1000 },
    ]);
    await expect(extractUploadedFile("liar.docx", liar)).rejects.toMatchObject({ status: 422 });

    const declaredHuge = makeZip([
      { name: "[Content_Types].xml", data: "<Types/>" },
      ...Array.from({ length: 5 }, (_, i) => ({ name: `word/f${i}.xml`, data: "x", declaredSize: 60 * 1024 * 1024 })),
      { name: "word/document.xml", data: "<w:p/>" },
    ]);
    await expect(extractUploadedFile("huge.docx", declaredHuge)).rejects.toMatchObject({ status: 413 });
  });

  it("splits long sections into parts under the size cap", () => {
    const parts = splitIntoParts(
      [
        { heading: "Page 1", text: "a".repeat(600) },
        { heading: "Page 2", text: "b".repeat(600) },
        { heading: "Page 3", text: `${"c".repeat(900)}\n\n${"d".repeat(900)}` },
      ],
      1000,
    );
    expect(parts.length).toBeGreaterThanOrEqual(4);
    expect(parts.every((p) => p.length <= 1000)).toBe(true);
    expect(parts.join("\n")).toContain("## Page 3");
  });
});

// ── Integration: POST /api/docs/upload ───────────────────────────────────────

describe("MNX-092 POST /api/docs/upload", () => {
  let db: DbClient;
  let app: ReturnType<typeof createApp>;

  beforeAll(async () => {
    db = await createDbClient({ pgliteDataDir: "memory" });
    await runMigrations(db);
    await ensureSeedData(db);
    app = createApp(db, { rateLimit: { enabled: false } });
  });

  afterAll(async () => {
    await db.close();
  });

  function upload(file: Buffer | Blob, filename: string, fields: Record<string, string> = {}) {
    const form = new FormData();
    form.append("file", file instanceof Blob ? file : new Blob([new Uint8Array(file)]), filename);
    for (const [k, v] of Object.entries(fields)) form.append(k, v);
    return app.request("/api/docs/upload", {
      method: "POST",
      headers: { Authorization: `Bearer ${DEV_MCP_TOKEN}` },
      body: form,
    });
  }

  it("uploads a 300-page PDF with an API token, splits it, and makes it searchable", async () => {
    const pages = Array.from({ length: 300 }, (_, i) => pageText(i));
    pages[211] = "This page explains the xylophonic reticulation procedure for deploys in detail.";
    const pdf = makePdf(pages);
    const res = await upload(pdf, "field-manual.pdf", { scope: "project", tier: "reference" });
    expect(res.status).toBe(201);
    const body = (await res.json()) as {
      documents: Array<{ id: string; title: string; chunkCount: number; mimeType: string; sourceUri: string }>;
      deduplicated: boolean;
      file: { pageCount: number; kind: string };
    };
    expect(body.deduplicated).toBe(false);
    expect(body.file).toMatchObject({ kind: "pdf", pageCount: 300 });
    expect(body.documents.length).toBeGreaterThan(1);
    expect(body.documents[0].title).toMatch(/^field manual \(part 1\/\d+\)$/);
    expect(body.documents[0].mimeType).toBe("application/pdf");
    for (const d of body.documents) expect(d.chunkCount).toBeLessThanOrEqual(INPUT_LIMITS.maxDocumentChunks);

    const search = await app.request("/api/docs/search", {
      method: "POST",
      headers: { Authorization: `Bearer ${DEV_MCP_TOKEN}`, "Content-Type": "application/json" },
      body: JSON.stringify({ query: "xylophonic reticulation", topK: 3 }),
    });
    const { hits } = (await search.json()) as { hits: Array<{ content: string; heading: string | null }> };
    expect(hits[0].content).toContain("xylophonic reticulation");
    expect(hits[0].heading).toBe("Page 212");

    // Same bytes again: no re-embedding, the existing documents come back.
    const again = await upload(pdf, "copy.pdf");
    expect(again.status).toBe(200);
    const againBody = (await again.json()) as { deduplicated: boolean; documents: Array<{ id: string }> };
    expect(againBody.deduplicated).toBe(true);
    expect(againBody.documents.map((d) => d.id)).toEqual(body.documents.map((d) => d.id));
  }, 120_000);

  it("uploads markdown, redacting secrets", async () => {
    const md = "# Deploy notes\n\nUse key sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789ABCD to deploy the thing.";
    const res = await upload(Buffer.from(md), "notes.md");
    expect(res.status).toBe(201);
    const body = (await res.json()) as { documents: Array<{ id: string; title: string }> };
    expect(body.documents).toHaveLength(1);
    expect(body.documents[0].title).toBe("Deploy notes");
    const chunks = await db.query<{ content: string }>(`SELECT content FROM document_chunks WHERE document_id = $1`, [
      body.documents[0].id,
    ]);
    expect(chunks.rows.map((r) => r.content).join("")).not.toContain("sk-ant-api03-abcdefghij");
  });

  it("MNX-093 with a sourceUri, dedups by path and replaces the document when the file changes", async () => {
    const auth = { Authorization: `Bearer ${DEV_MCP_TOKEN}` };
    const v1 = Buffer.from("# Runbook\n\nRestart the worker when the queue backs up.\n");
    // The same bytes at another path (or none) don't count as a duplicate of this path.
    expect((await upload(v1, "runbook.md")).status).toBe(201);
    const first = await upload(v1, "runbook.md", { sourceUri: "memonix-push://p/docs/runbook.md" });
    expect(first.status).toBe(201);
    const id = ((await first.json()) as { documents: Array<{ id: string }> }).documents[0].id;

    const same = await upload(v1, "runbook.md", { sourceUri: "memonix-push://p/docs/runbook.md" });
    expect(same.status).toBe(200);
    expect(await same.json()).toMatchObject({ deduplicated: true, documents: [{ id }] });

    const v2 = Buffer.from("# Runbook\n\nRestart the worker, then drain the dead-letter queue.\n");
    const changed = await upload(v2, "runbook.md", { sourceUri: "memonix-push://p/docs/runbook.md" });
    expect(changed.status).toBe(201);
    expect(await changed.json()).toMatchObject({ deduplicated: false, documents: [{ id }] });

    const listed = await app.request(`/api/docs?source=${encodeURIComponent("memonix-push://p/")}`, { headers: auth });
    const docs = ((await listed.json()) as { documents: Array<{ id: string; metadata: { fileSha256?: string } }> }).documents;
    expect(docs.map((d) => d.id)).toEqual([id]);
    expect(docs[0].metadata.fileSha256).toHaveLength(64);
  });

  it("rejects bad MIME, a missing file, non-multipart bodies and oversize uploads", async () => {
    expect((await upload(Buffer.from("not really"), "fake.pdf")).status).toBe(415);
    expect((await upload(Buffer.from("MZ\x90\x00"), "tool.exe")).status).toBe(415);

    const noFile = new FormData();
    noFile.append("title", "x");
    const missing = await app.request("/api/docs/upload", {
      method: "POST",
      headers: { Authorization: `Bearer ${DEV_MCP_TOKEN}` },
      body: noFile,
    });
    expect(missing.status).toBe(400);

    const json = await app.request("/api/docs/upload", {
      method: "POST",
      headers: { Authorization: `Bearer ${DEV_MCP_TOKEN}`, "Content-Type": "application/json" },
      body: JSON.stringify({ content: "x" }),
    });
    expect(json.status).toBe(415);

    // Over the plan's file size cap (but under the body cap): rejected by the service.
    const big = Buffer.alloc(INPUT_LIMITS.maxUploadBytesFree + 1024, 0x61);
    const over = await upload(big, "big.txt");
    expect(over.status).toBe(413);

    // Over the upload body cap: rejected by the middleware from Content-Length.
    const huge = await app.request("/api/docs/upload", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${DEV_MCP_TOKEN}`,
        "Content-Type": "multipart/form-data; boundary=x",
        "Content-Length": String(INPUT_LIMITS.maxUploadBytes + 2 * 1024 * 1024),
      },
      body: "--x--",
    });
    expect(huge.status).toBe(413);
  });

  it("rejects a zip bomb uploaded as .docx", async () => {
    const bomb = makeZip([
      { name: "[Content_Types].xml", data: "<Types/>" },
      { name: "word/document.xml", data: Buffer.alloc(30 * 1024 * 1024) },
    ]);
    const res = await upload(bomb, "bomb.docx");
    expect(res.status).toBe(413);
    expect(((await res.json()) as { error: string }).error).toMatch(/zip bomb/);
  });

  it("requires auth", async () => {
    const form = new FormData();
    form.append("file", new Blob(["# hi there"]), "a.md");
    const res = await app.request("/api/docs/upload", { method: "POST", body: form });
    expect(res.status).toBe(401);
  });
});
