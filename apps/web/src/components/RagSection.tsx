import { useCallback, useEffect, useState } from "react";
import type { DocSearchHit, DocTier, DocumentRecord, MemoryScope, ProjectSummary } from "@memonix/shared";
import { Database, FileText, Plus, Search, Trash2, Upload } from "lucide-react";
import { api } from "../lib/api";

const UPLOAD_ACCEPT = ".md,.markdown,.mdx,.txt,.html,.htm,.pdf,.epub,.docx";

interface RagSectionProps {
  projects: ProjectSummary[];
  selectedProjectId: string;
  scopeFilter?: MemoryScope;
  projectId?: string;
  teamId?: string;
  embedded?: boolean;
}

export function RagSection({
  projects,
  selectedProjectId,
  scopeFilter,
  projectId,
  teamId,
  embedded = false,
}: RagSectionProps) {
  const [docs, setDocs] = useState<DocumentRecord[]>([]);
  const [tierFilter, setTierFilter] = useState<string>("");
  const [searchQuery, setSearchQuery] = useState("");
  const [hits, setHits] = useState<DocSearchHit[] | null>(null);
  const [searching, setSearching] = useState(false);

  // Ingest modal/panel
  const [showIngest, setShowIngest] = useState(false);
  const [title, setTitle] = useState("");
  const [sourceUri, setSourceUri] = useState("");
  const [tier, setTier] = useState<DocTier>("spec");
  const [scope, setScope] = useState<MemoryScope>(scopeFilter ?? "project");
  const [project, setProject] = useState(projectId ?? selectedProjectId);
  const [content, setContent] = useState("");
  const [mode, setMode] = useState<"paste" | "file">("file");
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [ingestError, setIngestError] = useState<string | null>(null);
  const [ingestNotice, setIngestNotice] = useState<string | null>(null);

  const effectiveScope = scopeFilter ?? scope;
  const effectiveProject = scopeFilter === "project" ? projectId || selectedProjectId : project;

  const loadDocs = useCallback(async () => {
    const res = await api.listDocs({
      tier: tierFilter || undefined,
      scope: scopeFilter ?? "all",
      project: scopeFilter === "project" ? projectId || undefined : undefined,
      team: scopeFilter === "team" ? teamId || undefined : undefined,
    });
    setDocs(res.documents);
  }, [tierFilter, scopeFilter, projectId, teamId]);

  useEffect(() => {
    void loadDocs();
  }, [loadDocs]);

  useEffect(() => {
    setHits(null);
    if (scopeFilter) setScope(scopeFilter);
    if (projectId) setProject(projectId);
  }, [scopeFilter, projectId, teamId]);

  async function handleSearch(e: React.FormEvent) {
    e.preventDefault();
    if (!searchQuery.trim()) {
      setHits(null);
      return;
    }
    setSearching(true);
    try {
      const res = await api.searchDocs({
        query: searchQuery.trim(),
        tier: (tierFilter as DocTier) || undefined,
        scope: scopeFilter ?? "all",
        project: scopeFilter === "project" ? projectId || undefined : undefined,
        team: scopeFilter === "team" ? teamId || undefined : undefined,
        topK: 8,
      });
      setHits(res.hits);
    } finally {
      setSearching(false);
    }
  }

  async function handleIngest(e: React.FormEvent) {
    e.preventDefault();
    setIngestError(null);
    setIngestNotice(null);
    const target = {
      sourceUri: sourceUri || undefined,
      tier,
      scope: effectiveScope,
      project: effectiveScope === "project" ? effectiveProject || undefined : undefined,
      team: effectiveScope === "team" ? teamId || undefined : undefined,
    };
    setBusy(true);
    try {
      if (mode === "file") {
        if (!file) {
          setIngestError("Choose a file to upload.");
          return;
        }
        const res = await api.uploadDoc({ ...target, file, title: title.trim() || undefined });
        const pages = res.file.pageCount ? `${res.file.pageCount} pages, ` : "";
        setIngestNotice(
          res.deduplicated
            ? `${res.file.name} was already indexed (${res.documents.length} document${res.documents.length === 1 ? "" : "s"}).`
            : `Indexed ${res.file.name}: ${pages}${res.documents.length} document${res.documents.length === 1 ? "" : "s"}.`,
        );
        setFile(null);
      } else {
        await api.ingestDoc({ ...target, title, content });
        setContent("");
        setShowIngest(false);
      }
      setTitle("");
      setSourceUri("");
      await loadDocs();
    } catch (err) {
      setIngestError(err instanceof Error ? err.message : "Upload failed.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-6">
      {!embedded ? (
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h2 className="text-2xl font-semibold tracking-tight text-white">RAG Knowledge Base</h2>
            <p className="mt-1 text-sm text-zinc-400">
              Semantic memory powered by hybrid BM25/FTS + pgvector cosine similarity (RRF) with
              section citations and tier filters.
            </p>
          </div>
          <button
            type="button"
            onClick={() => setShowIngest((v) => !v)}
            className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-500 px-3.5 py-2 text-sm font-medium text-white hover:bg-indigo-400"
          >
            <Plus className="h-4 w-4" />
            Ingest Document
          </button>
        </div>
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-xs text-zinc-400">
            Hybrid BM25/FTS + pgvector RAG knowledge base scoped to this{" "}
            <span className="font-medium text-zinc-200">{scopeFilter ?? "workspace"}</span>.
          </p>
          <button
            type="button"
            onClick={() => setShowIngest((v) => !v)}
            className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-500 px-3.5 py-2 text-xs font-medium text-white hover:bg-indigo-400"
          >
            <Plus className="h-4 w-4" />
            Ingest Document
          </button>
        </div>
      )}

      {/* Ingest Form */}
      {showIngest && (
        <form
          onSubmit={handleIngest}
          className="rounded-xl border border-zinc-800 bg-zinc-900/70 p-5 space-y-3"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-sm font-semibold text-white">Add to the knowledge base</div>
            <div className="inline-flex rounded-lg border border-zinc-800 bg-zinc-950 p-0.5 text-xs">
              {(["file", "paste"] as const).map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => setMode(m)}
                  className={`rounded-md px-2.5 py-1 ${mode === m ? "bg-indigo-500 text-white" : "text-zinc-400 hover:text-white"}`}
                >
                  {m === "file" ? "Upload file" : "Paste text"}
                </button>
              ))}
            </div>
          </div>
          {mode === "file" ? (
            <label className="flex cursor-pointer flex-col items-center justify-center gap-1.5 rounded-lg border border-dashed border-zinc-700 bg-zinc-950/60 px-4 py-6 text-center hover:border-indigo-500">
              <Upload className="h-5 w-5 text-zinc-400" />
              <span className="text-sm text-zinc-200">{file ? file.name : "Choose a PDF, EPUB, DOCX, HTML, Markdown or text file"}</span>
              <span className="text-xs text-zinc-500">
                {file
                  ? `${(file.size / (1024 * 1024)).toFixed(1)} MB`
                  : "Up to 10 MB on Free, 25 MB on paid plans. Books are split into several documents."}
              </span>
              <input
                type="file"
                accept={UPLOAD_ACCEPT}
                className="sr-only"
                onChange={(e) => setFile(e.target.files?.[0] ?? null)}
              />
            </label>
          ) : null}
          <div className="grid gap-3 sm:grid-cols-2">
            <input
              type="text"
              required={mode === "paste"}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder={mode === "file" ? "Title (optional, taken from the file)" : "Document Title (e.g. Auth OAuth 2.1 Spec)"}
              className="rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 text-sm text-white outline-none focus:border-indigo-500"
            />
            <input
              type="text"
              value={sourceUri}
              onChange={(e) => setSourceUri(e.target.value)}
              placeholder="Source URI / Path (e.g. docs/oauth.md)"
              className="rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 text-sm text-white outline-none focus:border-indigo-500"
            />
          </div>
          <div className="grid gap-3 sm:grid-cols-3">
            <select
              value={tier}
              onChange={(e) => setTier(e.target.value as DocTier)}
              className="rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 text-sm text-zinc-200 outline-none"
            >
              <option value="core">Tier: Core</option>
              <option value="spec">Tier: Spec</option>
              <option value="code">Tier: Code</option>
              <option value="runbook">Tier: Runbook</option>
              <option value="reference">Tier: Reference</option>
            </select>
            {!scopeFilter ? (
              <>
                <select
                  value={scope}
                  onChange={(e) => setScope(e.target.value as MemoryScope)}
                  className="rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 text-sm text-zinc-200 outline-none"
                >
                  <option value="project">Scope: Project</option>
                  <option value="team">Scope: Group</option>
                  <option value="org">Scope: Org</option>
                  <option value="private">Scope: Private</option>
                </select>
                <select
                  value={project}
                  onChange={(e) => setProject(e.target.value)}
                  className="rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 text-sm text-zinc-200 outline-none"
                >
                  {projects.map((p) => (
                    <option key={p.id} value={p.id}>
                      Project: {p.name}
                    </option>
                  ))}
                </select>
              </>
            ) : (
              <div className="sm:col-span-2 flex items-center rounded-lg border border-zinc-800 bg-zinc-950/60 px-3 py-2 text-xs text-zinc-400">
                Scope: <strong className="ml-1.5 capitalize text-zinc-200">{scopeFilter}</strong>
              </div>
            )}
          </div>
          {mode === "paste" ? (
            <textarea
              rows={8}
              required
              value={content}
              onChange={(e) => setContent(e.target.value)}
              placeholder="# Section Heading&#10;&#10;Paste markdown, spec, or code documentation here..."
              className="w-full rounded-lg border border-zinc-800 bg-zinc-950 p-3 font-mono text-xs text-zinc-100 outline-none focus:border-indigo-500"
            />
          ) : null}
          {ingestError ? <p className="text-xs text-red-400">{ingestError}</p> : null}
          {ingestNotice ? <p className="text-xs text-emerald-400">{ingestNotice}</p> : null}
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowIngest(false)}
              className="rounded-lg px-3 py-1.5 text-xs text-zinc-400 hover:text-white"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={busy}
              className="rounded-lg bg-indigo-500 px-4 py-1.5 text-xs font-medium text-white hover:bg-indigo-400 disabled:opacity-60"
            >
              {busy ? (mode === "file" ? "Uploading…" : "Indexing…") : mode === "file" ? "Upload & Index" : "Chunk & Index"}
            </button>
          </div>
        </form>
      )}

      {/* Live Hybrid Search Bar */}
      <form onSubmit={handleSearch} className="flex flex-wrap gap-2">
        <div className="relative flex-1 min-w-[240px]">
          <Search className="pointer-events-none absolute top-2.5 left-3 h-4 w-4 text-zinc-500" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Test hybrid RAG search (BM25/FTS + pgvector RRF)..."
            className="w-full rounded-lg border border-zinc-800 bg-zinc-900 py-2 pr-3 pl-9 text-sm text-white outline-none focus:border-indigo-500"
          />
        </div>
        <select
          value={tierFilter}
          onChange={(e) => setTierFilter(e.target.value)}
          className="rounded-lg border border-zinc-800 bg-zinc-900 px-3 py-2 text-sm text-zinc-200 outline-none"
        >
          <option value="">All tiers</option>
          <option value="core">Core</option>
          <option value="spec">Spec</option>
          <option value="code">Code</option>
          <option value="runbook">Runbook</option>
          <option value="reference">Reference</option>
        </select>
        <button
          type="submit"
          disabled={searching}
          className="rounded-lg bg-zinc-800 px-4 py-2 text-sm font-medium text-white hover:bg-zinc-700"
        >
          {searching ? "Searching..." : "Hybrid Search"}
        </button>
      </form>

      {/* Hybrid Search Results */}
      {hits && (
        <div className="space-y-2.5 rounded-xl border border-indigo-500/30 bg-indigo-500/5 p-4">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold uppercase tracking-wider text-indigo-300">
              Hybrid Search Results ({hits.length})
            </span>
            <button
              type="button"
              onClick={() => {
                setHits(null);
                setSearchQuery("");
              }}
              className="text-xs text-zinc-400 hover:text-white"
            >
              Clear results
            </button>
          </div>
          {hits.length === 0 ? (
            <div className="py-4 text-center text-xs text-zinc-400">No matching chunks found.</div>
          ) : (
            hits.map((h) => (
              <div
                key={h.chunkId}
                className="rounded-lg border border-zinc-800 bg-zinc-950/90 p-3.5 space-y-1.5"
              >
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="font-medium text-indigo-300">
                    {h.title}
                    {h.heading ? ` > ${h.heading}` : ""} (chunk #{h.chunkIndex})
                  </span>
                  <span className="font-mono text-[11px] text-zinc-400">
                    RRF {h.score.toFixed(4)} • FTS {h.lexicalScore.toFixed(3)} • Vec{" "}
                    {h.vectorScore.toFixed(3)}
                  </span>
                </div>
                <p className="text-xs leading-relaxed text-zinc-200 whitespace-pre-wrap">
                  {h.content}
                </p>
                {h.sourceUri && (
                  <div className="font-mono text-[11px] text-zinc-500">{h.sourceUri}</div>
                )}
              </div>
            ))
          )}
        </div>
      )}

      {/* Indexed Documents Table */}
      <div className="space-y-2.5">
        <div className="flex items-center gap-2 text-xs font-medium uppercase tracking-wider text-zinc-400">
          <Database className="h-3.5 w-3.5" />
          Indexed Documents ({docs.length})
        </div>
        {docs.length === 0 ? (
          <div className="rounded-xl border border-dashed border-zinc-800 py-10 text-center text-sm text-zinc-500">
            No documents indexed yet.
          </div>
        ) : (
          <div className="grid gap-3 md:grid-cols-2">
            {docs.map((d) => (
              <div
                key={d.id}
                className="group flex items-start justify-between gap-3 rounded-xl border border-zinc-800/80 bg-zinc-900/50 p-4"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <FileText className="h-4 w-4 shrink-0 text-indigo-400" />
                    <span className="truncate font-medium text-sm text-white">{d.title}</span>
                  </div>
                  {d.sourceUri && (
                    <div className="mt-1 truncate font-mono text-xs text-zinc-500">
                      {d.sourceUri}
                    </div>
                  )}
                  <div className="mt-2 flex flex-wrap gap-1.5 text-[11px]">
                    <span className="rounded bg-indigo-500/15 px-1.5 py-0.5 text-indigo-300">
                      {d.tier}
                    </span>
                    <span className="rounded bg-zinc-800 px-1.5 py-0.5 text-zinc-300">
                      {d.scope}
                    </span>
                    <span className="rounded bg-zinc-800 px-1.5 py-0.5 text-zinc-400">
                      {d.chunkCount} chunks
                    </span>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={async () => {
                    await api.deleteDoc(d.id);
                    await loadDocs();
                  }}
                  className="text-zinc-600 opacity-0 transition hover:text-rose-400 group-hover:opacity-100"
                >
                  <Trash2 className="h-4 w-4" />
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
