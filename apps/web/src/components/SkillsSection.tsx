import { useCallback, useEffect, useState } from "react";
import type {
  MemoryScope,
  ProjectSummary,
  SkillFileRecord,
  SkillRecord,
  SkillVersionRecord,
  TeamSummary,
} from "@memonix/shared";
import {
  ArrowRightLeft,
  BookMarked,
  Check,
  Copy,
  FileCode2,
  FilePlus2,
  FileText,
  History,
  PenLine,
  Search,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { api } from "../lib/api";

const ALL_HARNESSES = [
  "claude-code",
  "cursor",
  "codex",
  "gemini-cli",
  "antigravity",
  "windsurf",
  "other",
];

const HARNESS_OPTIONS = ["all", ...ALL_HARNESSES];

function parseSkillFile(
  fileName: string,
  rawText: string,
): { name: string; description: string; content: string } {
  let fmName = "";
  let fmDescription = "";
  let body = rawText;

  const fmMatch = rawText.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  if (fmMatch) {
    const fmBlock = fmMatch[1] ?? "";
    body = rawText.slice(fmMatch[0].length);

    const nameMatch = fmBlock.match(/^name:\s*(.+)$/m);
    if (nameMatch?.[1]) {
      fmName = nameMatch[1].trim().replace(/^["']|["']$/g, "");
    }

    const descMatch = fmBlock.match(/^description:\s*(.+)$/m);
    if (descMatch?.[1]) {
      const val = descMatch[1].trim();
      if (val === ">" || val === "|" || val === ">-" || val === "|-") {
        const afterDesc = fmBlock.slice((descMatch.index ?? 0) + descMatch[0].length);
        const lines: string[] = [];
        for (const line of afterDesc.split(/\r?\n/)) {
          if (!line.trim()) continue;
          if (/^\s+/.test(line)) {
            lines.push(line.trim());
          } else {
            break;
          }
        }
        fmDescription = lines.join(" ").trim();
      } else {
        fmDescription = val.replace(/^["']|["']$/g, "");
      }
    }
  }

  const baseFileName = fileName
    .replace(/\.[^.]+$/, "")
    .replace(/[^a-zA-Z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "");

  const h1Match = body.match(/^#\s+(.+)$/m);
  const headingName = h1Match?.[1]?.trim() ?? "";

  let derivedName = fmName;
  if (!derivedName) {
    if (baseFileName.toLowerCase() === "skill" && headingName) {
      derivedName = headingName;
    } else if (baseFileName.length >= 2) {
      derivedName = baseFileName;
    } else if (headingName.length >= 2) {
      derivedName = headingName;
    } else {
      derivedName = "uploaded-skill";
    }
  }
  derivedName = derivedName.slice(0, 120);

  let derivedDescription = fmDescription;
  if (!derivedDescription) {
    const firstLine = body
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find(
        (l) =>
          l.length >= 4 &&
          !l.startsWith("#") &&
          !l.startsWith("```") &&
          !l.startsWith("---"),
      );
    derivedDescription = firstLine || `Skill instructions uploaded from ${fileName}`;
  }
  if (derivedDescription.length < 4) {
    derivedDescription = `Skill instructions uploaded from ${fileName}`;
  }
  derivedDescription = derivedDescription.slice(0, 500);

  return {
    name: derivedName,
    description: derivedDescription,
    content: rawText,
  };
}

export interface SkillsSectionProps {
  scopeFilter?: MemoryScope;
  projectId?: string;
  teamId?: string;
  projects?: ProjectSummary[];
  teams?: TeamSummary[];
  harnessFilter?: string;
  embedded?: boolean;
  onAutoCreatedProjects?: (projects: ProjectSummary[]) => void;
}

export function SkillsSection({
  scopeFilter,
  projectId,
  teamId,
  projects = [],
  teams = [],
  harnessFilter,
  embedded = false,
  onAutoCreatedProjects,
}: SkillsSectionProps) {
  const [skills, setSkills] = useState<Array<Omit<SkillRecord, "content">>>([]);
  const [query, setQuery] = useState("");
  const [localHarness, setLocalHarness] = useState("all");
  const [selected, setSelected] = useState<{
    skill: SkillRecord;
    versions: SkillVersionRecord[];
    files: SkillFileRecord[];
  } | null>(null);
  const [showEditor, setShowEditor] = useState(false);
  const [copied, setCopied] = useState(false);

  // Skill file UI state
  const [showAddFile, setShowAddFile] = useState(false);
  const [newFilePath, setNewFilePath] = useState("");
  const [newFileContent, setNewFileContent] = useState("");
  const [expandedFileId, setExpandedFileId] = useState<string | null>(null);

  // Move skill UI state
  const [showMovePanel, setShowMovePanel] = useState(false);
  const [moveScope, setMoveScope] = useState<MemoryScope>("project");
  const [moveProjectId, setMoveProjectId] = useState("");
  const [moveTeamId, setMoveTeamId] = useState("");
  const [moving, setMoving] = useState(false);
  const [moveError, setMoveError] = useState<string | null>(null);
  const [moveNotice, setMoveNotice] = useState<string | null>(null);

  // Editor form
  const [editorMode, setEditorMode] = useState<"upload" | "manual">("upload");
  const [isEditingExisting, setIsEditingExisting] = useState(false);
  const [uploadedFileName, setUploadedFileName] = useState<string | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [content, setContent] = useState("");
  const [scope, setScope] = useState<MemoryScope>(scopeFilter ?? "team");
  const [selectedHarnesses, setSelectedHarnesses] = useState<string[]>(
    harnessFilter && harnessFilter !== "all" ? [harnessFilter] : ALL_HARNESSES.slice(0, 5),
  );
  const [changelog, setChangelog] = useState("");
  const [pendingFiles, setPendingFiles] = useState<
    Array<{ path: string; content: string; mimeType?: string }>
  >([]);

  const activeHarness = harnessFilter ?? localHarness;

  const loadSkills = useCallback(async () => {
    const res = await api.listSkills({
      q: query || undefined,
      harness: activeHarness === "all" ? undefined : activeHarness,
      scope: scopeFilter ?? "all",
      project: scopeFilter === "project" ? projectId || undefined : undefined,
      team: scopeFilter === "team" ? teamId || undefined : undefined,
    });
    setSkills(res.skills);
  }, [query, activeHarness, scopeFilter, projectId, teamId]);

  useEffect(() => {
    void loadSkills();
  }, [loadSkills]);

  useEffect(() => {
    setSelected(null);
    setShowEditor(false);
    setShowAddFile(false);
    setExpandedFileId(null);
    setShowMovePanel(false);
    setMoveError(null);
    setMoveNotice(null);
  }, [scopeFilter, projectId, teamId, harnessFilter]);

  async function openSkill(slug: string) {
    const detail = await api.getSkill(slug);
    setSelected(detail);
    setShowEditor(false);
    setShowAddFile(false);
    setExpandedFileId(null);
    setShowMovePanel(false);
    setMoveError(null);
  }

  function openMovePanel(skill: SkillRecord) {
    const defaultTargetScope: MemoryScope =
      skill.scope === "private"
        ? projects.length > 0
          ? "project"
          : teams.length > 0
            ? "team"
            : "project"
        : skill.scope === "project"
          ? teams.length > 0
            ? "team"
            : "private"
          : projects.length > 0
            ? "project"
            : "private";
    setMoveScope(defaultTargetScope);
    setMoveProjectId(skill.projectId ?? projects[0]?.id ?? "");
    setMoveTeamId(skill.teamId ?? teams[0]?.id ?? "");
    setMoveError(null);
    setShowMovePanel((v) => !v);
  }

  async function handleMoveSkill(e: React.FormEvent) {
    e.preventDefault();
    if (!selected) return;
    setMoving(true);
    setMoveError(null);
    try {
      const res = await api.moveSkill(selected.skill.id, {
        scope: moveScope,
        project: moveScope === "project" ? moveProjectId || undefined : undefined,
        team: moveScope === "team" ? moveTeamId || undefined : undefined,
      });
      setShowMovePanel(false);
      await loadSkills();

      const targetLabel =
        moveScope === "project"
          ? `project "${projects.find((p) => p.id === res.skill.projectId)?.name ?? "selected project"}"`
          : moveScope === "team"
            ? `group "${teams.find((t) => t.id === res.skill.teamId)?.name ?? "selected group"}"`
            : moveScope === "private"
              ? "Personal"
              : "Organization";

      const stillVisibleInCurrentFilter =
        !scopeFilter ||
        (scopeFilter === res.skill.scope &&
          (scopeFilter !== "project" || !projectId || res.skill.projectId === projectId) &&
          (scopeFilter !== "team" || !teamId || res.skill.teamId === teamId));

      if (stillVisibleInCurrentFilter) {
        await openSkill(res.skill.slug);
      } else {
        setSelected(null);
      }
      setMoveNotice(`Moved "${res.skill.name}" to ${targetLabel}.`);
    } catch (err) {
      setMoveError(err instanceof Error ? err.message : "Failed to move skill");
    } finally {
      setMoving(false);
    }
  }

  function startEdit(skill?: SkillRecord) {
    setPendingFiles([]);
    setUploadedFileName(null);
    setSaveError(null);
    setIsDragging(false);
    if (skill) {
      setIsEditingExisting(true);
      setEditorMode("upload");
      setName(skill.name);
      setDescription(skill.description);
      setContent(skill.content);
      setScope(skill.scope);
      setSelectedHarnesses(
        skill.harnessTags.length > 0 ? skill.harnessTags : ALL_HARNESSES.slice(0, 5),
      );
      setChangelog("");
    } else {
      setIsEditingExisting(false);
      setEditorMode("upload");
      setName("");
      setDescription("");
      setContent("");
      setScope(scopeFilter ?? "team");
      setSelectedHarnesses(
        activeHarness !== "all" ? [activeHarness] : ALL_HARNESSES.slice(0, 5),
      );
      setChangelog("Initial version");
    }
    setShowEditor(true);
  }

  async function processUploadedSkillFiles(fileList: FileList | File[]) {
    const files = Array.from(fileList);
    if (files.length === 0) return;
    setSaveError(null);

    // Zip archives aren't accepted: drop the SKILL.md and its files (or the folder) instead.
    if (files.some((f) => /\.zip$/i.test(f.name))) {
      setSaveError("Zip archives aren't accepted. Drop the SKILL.md and its supporting files instead.");
      return;
    }

    const primaryIdx = (() => {
      const skillMdIdx = files.findIndex((f) => f.name.toLowerCase() === "skill.md");
      if (skillMdIdx >= 0) return skillMdIdx;
      const mdIdx = files.findIndex((f) => /\.(md|markdown)$/i.test(f.name));
      return mdIdx >= 0 ? mdIdx : 0;
    })();

    const primaryFile = files[primaryIdx]!;
    const primaryText = await primaryFile.text();
    if (primaryText.trim().length < 10) {
      setSaveError("Skill file content must be at least 10 characters.");
      return;
    }

    const parsed = parseSkillFile(primaryFile.name, primaryText);
    setUploadedFileName(primaryFile.name);
    setName((prev) => (isEditingExisting && prev ? prev : parsed.name));
    setDescription(parsed.description);
    setContent(parsed.content);

    const extraFiles: Array<{ path: string; content: string; mimeType?: string }> = [];
    for (let i = 0; i < files.length; i++) {
      if (i === primaryIdx) continue;
      const f = files[i]!;
      const text = await f.text();
      extraFiles.push({
        path: f.name,
        content: text,
        mimeType: f.type || "text/plain",
      });
    }
    if (extraFiles.length > 0) {
      setPendingFiles((prev) => {
        const map = new Map(prev.map((f) => [f.path, f]));
        for (const f of extraFiles) map.set(f.path, f);
        return Array.from(map.values());
      });
    }
  }

  async function handlePrimarySkillFileInput(e: React.ChangeEvent<HTMLInputElement>) {
    if (e.target.files) {
      await processUploadedSkillFiles(e.target.files);
    }
    e.target.value = "";
  }

  async function handleSkillFileDrop(e: React.DragEvent<HTMLLabelElement>) {
    e.preventDefault();
    setIsDragging(false);
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      await processUploadedSkillFiles(e.dataTransfer.files);
    }
  }

  function toggleHarnessTag(tag: string) {
    setSelectedHarnesses((prev) =>
      prev.includes(tag) ? prev.filter((t) => t !== tag) : [...prev, tag],
    );
  }

  async function handleEditorFileUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const fileList = e.target.files;
    if (!fileList || fileList.length === 0) return;
    const uploaded: Array<{ path: string; content: string; mimeType?: string }> = [];
    for (const file of Array.from(fileList)) {
      const text = await file.text();
      uploaded.push({
        path: file.name,
        content: text,
        mimeType: file.type || "text/plain",
      });
    }
    setPendingFiles((prev) => {
      const map = new Map(prev.map((f) => [f.path, f]));
      for (const f of uploaded) map.set(f.path, f);
      return Array.from(map.values());
    });
    e.target.value = "";
  }

  async function handleSaveSkill(e: React.FormEvent) {
    e.preventDefault();
    setSaveError(null);
    if (!content.trim() || content.trim().length < 10) {
      setSaveError("Please upload a skill file (or enter at least 10 characters of instructions).");
      return;
    }
    if (name.trim().length < 2) {
      setSaveError("Skill name must be at least 2 characters.");
      return;
    }
    if (description.trim().length < 4) {
      setSaveError("Skill description must be at least 4 characters.");
      return;
    }
    try {
      const effectiveScope = scopeFilter ?? scope;
      const res = await api.upsertSkill({
        name: name.trim(),
        description: description.trim(),
        content,
        scope: effectiveScope,
        project: effectiveScope === "project" ? projectId || undefined : undefined,
        team: effectiveScope === "team" ? teamId || undefined : undefined,
        harnessTags: selectedHarnesses.length > 0 ? selectedHarnesses : undefined,
        changelog: changelog || undefined,
        files: pendingFiles.length > 0 ? pendingFiles : undefined,
      });
      if (res.autoCreatedProjects && res.autoCreatedProjects.length > 0) {
        onAutoCreatedProjects?.(res.autoCreatedProjects);
      }
      setShowEditor(false);
      setPendingFiles([]);
      setUploadedFileName(null);
      await loadSkills();
      await openSkill(res.skill.slug);
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : "Failed to save skill");
    }
  }

  async function handleAddSkillFile(e: React.FormEvent) {
    e.preventDefault();
    if (!selected || !newFilePath.trim()) return;
    await api.upsertSkillFile(selected.skill.id, {
      path: newFilePath.trim(),
      content: newFileContent,
    });
    setNewFilePath("");
    setNewFileContent("");
    setShowAddFile(false);
    await openSkill(selected.skill.slug);
  }

  async function handleDirectFileUpload(e: React.ChangeEvent<HTMLInputElement>) {
    if (!selected) return;
    const fileList = e.target.files;
    if (!fileList || fileList.length === 0) return;
    for (const file of Array.from(fileList)) {
      const text = await file.text();
      await api.upsertSkillFile(selected.skill.id, {
        path: file.name,
        content: text,
        mimeType: file.type || "text/plain",
      });
    }
    e.target.value = "";
    await openSkill(selected.skill.slug);
  }

  async function handleDeleteSkillFile(fileId: string) {
    if (!selected) return;
    await api.deleteSkillFile(selected.skill.id, fileId);
    await openSkill(selected.skill.slug);
  }

  return (
    <div className="space-y-5">
      {!embedded ? (
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h2 className="text-2xl font-semibold tracking-tight text-white">Harness Skills</h2>
            <p className="mt-1 text-sm text-zinc-400">
              Versioned procedural instructions (SKILL.md, runbooks) served verbatim via{" "}
              <code className="text-indigo-300">get_skill</code> — never summarized or mangled.
            </p>
          </div>
          <button
            type="button"
            onClick={() => startEdit()}
            className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-500 px-3.5 py-2 text-sm font-medium text-white hover:bg-indigo-400"
          >
            <Upload className="h-4 w-4" />
            Upload Skill
          </button>
        </div>
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="relative flex-1 min-w-[220px]">
            <Search className="pointer-events-none absolute top-2.5 left-3 h-4 w-4 text-zinc-500" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search skills by name or description..."
              className="w-full rounded-lg border border-zinc-800 bg-zinc-900 py-2 pr-3 pl-9 text-sm text-white outline-none focus:border-indigo-500"
            />
          </div>
          <button
            type="button"
            onClick={() => startEdit()}
            className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-500 px-3.5 py-2 text-xs font-medium text-white hover:bg-indigo-400"
          >
            <Upload className="h-4 w-4" />
            Upload Skill
          </button>
        </div>
      )}

      {/* Search + Harness filter pills (standalone mode) */}
      {!embedded && (
        <div className="flex flex-wrap items-center gap-3">
          <div className="relative flex-1 min-w-[220px]">
            <Search className="pointer-events-none absolute top-2.5 left-3 h-4 w-4 text-zinc-500" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search skills by name or description..."
              className="w-full rounded-lg border border-zinc-800 bg-zinc-900 py-2 pr-3 pl-9 text-sm text-white outline-none focus:border-indigo-500"
            />
          </div>
          <div className="flex flex-wrap gap-1.5">
            {HARNESS_OPTIONS.map((h) => (
              <button
                key={h}
                type="button"
                onClick={() => setLocalHarness(h)}
                className={`rounded-lg border px-2.5 py-1.5 text-xs font-medium transition ${
                  activeHarness === h
                    ? "border-indigo-500/40 bg-indigo-500/15 text-indigo-300"
                    : "border-zinc-800 bg-zinc-900 text-zinc-400 hover:text-zinc-200"
                }`}
              >
                {h}
              </button>
            ))}
          </div>
        </div>
      )}

      {moveNotice && (
        <div className="flex items-center justify-between rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-4 py-2.5 text-xs text-emerald-300">
          <span>{moveNotice}</span>
          <button
            type="button"
            onClick={() => setMoveNotice(null)}
            className="text-emerald-400 hover:text-emerald-200"
          >
            ×
          </button>
        </div>
      )}

      <div className="grid gap-6 lg:grid-cols-5">
        {/* Left: Skill Cards */}
        <div className="space-y-2.5 lg:col-span-2">
          {skills.length === 0 ? (
            <div className="rounded-xl border border-dashed border-zinc-800 py-10 px-4 text-center text-sm text-zinc-500">
              No skills recorded here yet. Click{" "}
              <strong className="text-zinc-300">Upload Skill</strong> to add a skill file.
            </div>
          ) : (
            skills.map((s) => (
              <button
                key={s.id}
                type="button"
                onClick={() => openSkill(s.slug)}
                className={`w-full rounded-xl border p-4 text-left transition ${
                  selected?.skill.id === s.id
                    ? "border-indigo-500/50 bg-indigo-500/10"
                    : "border-zinc-800/80 bg-zinc-900/50 hover:border-zinc-700"
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-sm font-semibold text-white">{s.name}</span>
                  <span className="rounded bg-zinc-800 px-1.5 py-0.5 text-[11px] text-zinc-300">
                    v{s.version} • {s.scope}
                  </span>
                </div>
                <p className="mt-1.5 text-xs text-zinc-400 line-clamp-2">{s.description}</p>
                <div className="mt-2.5 flex flex-wrap gap-1">
                  {s.harnessTags.slice(0, 4).map((ht) => (
                    <span
                      key={ht}
                      className="rounded bg-zinc-950 px-1.5 py-0.5 text-[10px] text-zinc-400 ring-1 ring-zinc-800"
                    >
                      {ht}
                    </span>
                  ))}
                </div>
              </button>
            ))
          )}
        </div>

        {/* Right: Verbatim Viewer or Editor */}
        <div className="lg:col-span-3">
          {showEditor ? (
            <form
              onSubmit={handleSaveSkill}
              className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-5 space-y-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-sm font-semibold text-white">
                  {editorMode === "upload" ? "Upload Skill File" : "Write Skill Manually"}
                </div>
                <div className="inline-flex rounded-lg border border-zinc-800 bg-zinc-950 p-0.5 text-xs">
                  <button
                    type="button"
                    onClick={() => setEditorMode("upload")}
                    className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 font-medium transition ${
                      editorMode === "upload"
                        ? "bg-indigo-500/20 text-indigo-300"
                        : "text-zinc-400 hover:text-zinc-200"
                    }`}
                  >
                    <Upload className="h-3.5 w-3.5" />
                    Upload File
                  </button>
                  <button
                    type="button"
                    onClick={() => setEditorMode("manual")}
                    className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 font-medium transition ${
                      editorMode === "manual"
                        ? "bg-indigo-500/20 text-indigo-300"
                        : "text-zinc-400 hover:text-zinc-200"
                    }`}
                  >
                    <PenLine className="h-3.5 w-3.5" />
                    Write Manually
                  </button>
                </div>
              </div>

              {editorMode === "upload" ? (
                <>
                  <label
                    onDragOver={(e) => {
                      e.preventDefault();
                      setIsDragging(true);
                    }}
                    onDragLeave={() => setIsDragging(false)}
                    onDrop={handleSkillFileDrop}
                    className={`flex cursor-pointer flex-col items-center justify-center rounded-xl border-2 border-dashed px-6 py-8 text-center transition ${
                      isDragging
                        ? "border-indigo-400 bg-indigo-500/10"
                        : uploadedFileName
                          ? "border-emerald-500/40 bg-emerald-500/5 hover:border-emerald-400/60"
                          : "border-zinc-700 bg-zinc-950/60 hover:border-indigo-500/60 hover:bg-zinc-950"
                    }`}
                  >
                    <Upload
                      className={`mb-2.5 h-7 w-7 ${
                        uploadedFileName ? "text-emerald-400" : "text-indigo-400"
                      }`}
                    />
                    <span className="text-sm font-medium text-zinc-100">
                      {uploadedFileName
                        ? `Selected: ${uploadedFileName}`
                        : "Drop your SKILL.md (and optional supporting files) here"}
                    </span>
                    <span className="mt-1 text-xs text-zinc-400">
                      {uploadedFileName
                        ? "Click or drop again to replace • Name & description extracted automatically"
                        : "or click to browse • Frontmatter name & description are extracted automatically"}
                    </span>
                    <input
                      type="file"
                      multiple
                      onChange={handlePrimarySkillFileInput}
                      className="hidden"
                    />
                  </label>

                  {uploadedFileName && (
                    <div className="rounded-lg border border-zinc-800 bg-zinc-950/80 p-3.5 space-y-2">
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex items-center gap-2 min-w-0">
                          <FileText className="h-4 w-4 shrink-0 text-indigo-400" />
                          <div className="min-w-0">
                            <div className="truncate font-mono text-xs font-semibold text-white">
                              {name}
                            </div>
                            <div className="truncate text-xs text-zinc-400">{description}</div>
                          </div>
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          <span className="text-[11px] text-zinc-500">
                            {content.length.toLocaleString()} chars
                          </span>
                          <button
                            type="button"
                            onClick={() => setEditorMode("manual")}
                            className="text-[11px] text-indigo-400 hover:text-indigo-300"
                          >
                            Edit fields
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setUploadedFileName(null);
                              setContent("");
                            }}
                            className="rounded p-0.5 text-zinc-500 hover:text-rose-400"
                            title="Remove file"
                          >
                            <X className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>
                    </div>
                  )}

                  {!scopeFilter ? (
                    <div>
                      <div className="mb-1.5 text-[11px] font-medium uppercase tracking-wider text-zinc-500">
                        Scope
                      </div>
                      <select
                        value={scope}
                        onChange={(e) => setScope(e.target.value as MemoryScope)}
                        className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 text-sm text-zinc-200 outline-none"
                      >
                        <option value="team">Group</option>
                        <option value="project">Project</option>
                        <option value="org">Org</option>
                        <option value="private">Personal (Private)</option>
                      </select>
                    </div>
                  ) : (
                    <div className="flex items-center rounded-lg border border-zinc-800 bg-zinc-950/60 px-3 py-2 text-xs text-zinc-400">
                      Scope:{" "}
                      <strong className="ml-1.5 capitalize text-zinc-200">{scopeFilter}</strong>
                    </div>
                  )}

                  <div>
                    <div className="mb-1.5 text-[11px] font-medium uppercase tracking-wider text-zinc-500">
                      Target Harnesses
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {ALL_HARNESSES.map((h) => {
                        const active = selectedHarnesses.includes(h);
                        return (
                          <button
                            key={h}
                            type="button"
                            onClick={() => toggleHarnessTag(h)}
                            className={`rounded-md border px-2 py-1 text-[11px] transition ${
                              active
                                ? "border-indigo-500/40 bg-indigo-500/15 text-indigo-300"
                                : "border-zinc-800 bg-zinc-950 text-zinc-500 hover:text-zinc-300"
                            }`}
                          >
                            {h}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {pendingFiles.length > 0 && (
                    <div className="space-y-2 rounded-lg border border-zinc-800 bg-zinc-950/60 p-3">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-medium text-zinc-300">
                          Supporting Files ({pendingFiles.length})
                        </span>
                        <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-zinc-700 bg-zinc-900 px-2.5 py-1 text-xs text-zinc-200 hover:bg-zinc-800">
                          <Upload className="h-3.5 w-3.5 text-indigo-400" />
                          Add More
                          <input
                            type="file"
                            multiple
                            onChange={handleEditorFileUpload}
                            className="hidden"
                          />
                        </label>
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {pendingFiles.map((pf) => (
                          <span
                            key={pf.path}
                            className="inline-flex items-center gap-1.5 rounded bg-zinc-900 px-2 py-1 font-mono text-[11px] text-zinc-300 ring-1 ring-zinc-800"
                          >
                            {pf.path}
                            <button
                              type="button"
                              onClick={() =>
                                setPendingFiles((prev) => prev.filter((x) => x.path !== pf.path))
                              }
                              className="text-zinc-500 hover:text-rose-400"
                            >
                              ×
                            </button>
                          </span>
                        ))}
                      </div>
                    </div>
                  )}
                </>
              ) : (
                <>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <input
                      type="text"
                      required
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      placeholder="Skill slug/name (e.g. deploy-runbook)"
                      className="rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 text-sm text-white outline-none focus:border-indigo-500"
                    />
                    {!scopeFilter ? (
                      <select
                        value={scope}
                        onChange={(e) => setScope(e.target.value as MemoryScope)}
                        className="rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 text-sm text-zinc-200 outline-none"
                      >
                        <option value="team">Group</option>
                        <option value="project">Project</option>
                        <option value="org">Org</option>
                        <option value="private">Personal (Private)</option>
                      </select>
                    ) : (
                      <div className="flex items-center rounded-lg border border-zinc-800 bg-zinc-950/60 px-3 py-2 text-xs text-zinc-400">
                        Scope:{" "}
                        <strong className="ml-1.5 capitalize text-zinc-200">{scopeFilter}</strong>
                      </div>
                    )}
                  </div>
                  <input
                    type="text"
                    required
                    value={description}
                    onChange={(e) => setDescription(e.target.value)}
                    placeholder="Short description returned by search_skills"
                    className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 text-sm text-white outline-none focus:border-indigo-500"
                  />
                  <div>
                    <div className="mb-1.5 text-[11px] font-medium uppercase tracking-wider text-zinc-500">
                      Target Harnesses
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {ALL_HARNESSES.map((h) => {
                        const active = selectedHarnesses.includes(h);
                        return (
                          <button
                            key={h}
                            type="button"
                            onClick={() => toggleHarnessTag(h)}
                            className={`rounded-md border px-2 py-1 text-[11px] transition ${
                              active
                                ? "border-indigo-500/40 bg-indigo-500/15 text-indigo-300"
                                : "border-zinc-800 bg-zinc-950 text-zinc-500 hover:text-zinc-300"
                            }`}
                          >
                            {h}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                  <textarea
                    rows={10}
                    required
                    value={content}
                    onChange={(e) => setContent(e.target.value)}
                    placeholder="# Skill Name&#10;&#10;## Exact Instructions&#10;1. Step one..."
                    className="w-full rounded-lg border border-zinc-800 bg-zinc-950 p-3 font-mono text-xs text-zinc-100 outline-none focus:border-indigo-500"
                  />

                  {/* Optional Supporting Files Upload during Create/Edit */}
                  <div className="space-y-2 rounded-lg border border-zinc-800 bg-zinc-950/60 p-3">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-medium text-zinc-300">
                        Attach Skill Files (optional)
                      </span>
                      <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-zinc-700 bg-zinc-900 px-2.5 py-1 text-xs text-zinc-200 hover:bg-zinc-800">
                        <Upload className="h-3.5 w-3.5 text-indigo-400" />
                        Upload Files
                        <input
                          type="file"
                          multiple
                          onChange={handleEditorFileUpload}
                          className="hidden"
                        />
                      </label>
                    </div>
                    {pendingFiles.length > 0 && (
                      <div className="flex flex-wrap gap-1.5">
                        {pendingFiles.map((pf) => (
                          <span
                            key={pf.path}
                            className="inline-flex items-center gap-1.5 rounded bg-zinc-900 px-2 py-1 font-mono text-[11px] text-zinc-300 ring-1 ring-zinc-800"
                          >
                            {pf.path}
                            <button
                              type="button"
                              onClick={() =>
                                setPendingFiles((prev) => prev.filter((x) => x.path !== pf.path))
                              }
                              className="text-zinc-500 hover:text-rose-400"
                            >
                              ×
                            </button>
                          </span>
                        ))}
                      </div>
                    )}
                  </div>

                  <input
                    type="text"
                    value={changelog}
                    onChange={(e) => setChangelog(e.target.value)}
                    placeholder="Version changelog note (optional)"
                    className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 text-xs text-white outline-none focus:border-indigo-500"
                  />
                </>
              )}

              {saveError && (
                <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
                  {saveError}
                </div>
              )}

              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setShowEditor(false)}
                  className="rounded-lg px-3 py-1.5 text-xs text-zinc-400 hover:text-white"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={editorMode === "upload" && !content.trim()}
                  className="rounded-lg bg-indigo-500 px-4 py-1.5 text-xs font-medium text-white hover:bg-indigo-400 disabled:opacity-50"
                >
                  {editorMode === "upload" ? "Save Uploaded Skill" : "Save Skill Version"}
                </button>
              </div>
            </form>
          ) : selected ? (
            <div className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-5 space-y-4">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <h3 className="font-mono text-lg font-semibold text-white">
                    {selected.skill.name}
                  </h3>
                  <p className="mt-0.5 text-xs text-zinc-400">{selected.skill.description}</p>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      navigator.clipboard.writeText(selected.skill.content);
                      setCopied(true);
                      setTimeout(() => setCopied(false), 1500);
                    }}
                    className="inline-flex items-center gap-1 rounded-lg border border-zinc-700 px-2.5 py-1.5 text-xs text-zinc-200 hover:bg-zinc-800"
                  >
                    {copied ? (
                      <Check className="h-3.5 w-3.5 text-emerald-400" />
                    ) : (
                      <Copy className="h-3.5 w-3.5" />
                    )}
                    Copy Verbatim
                  </button>
                  <button
                    type="button"
                    onClick={() => openMovePanel(selected.skill)}
                    className="inline-flex items-center gap-1 rounded-lg border border-zinc-700 px-2.5 py-1.5 text-xs text-zinc-200 hover:bg-zinc-800"
                  >
                    <ArrowRightLeft className="h-3.5 w-3.5 text-indigo-400" />
                    Move
                  </button>
                  <button
                    type="button"
                    onClick={() => startEdit(selected.skill)}
                    className="rounded-lg bg-zinc-800 px-2.5 py-1.5 text-xs font-medium text-white hover:bg-zinc-700"
                  >
                    Edit / New Version
                  </button>
                  <button
                    type="button"
                    onClick={async () => {
                      await api.deleteSkill(selected.skill.id);
                      setSelected(null);
                      await loadSkills();
                    }}
                    className="rounded-lg border border-zinc-800 p-1.5 text-zinc-500 hover:text-rose-400"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
              </div>

              {showMovePanel && (
                <form
                  onSubmit={handleMoveSkill}
                  className="rounded-lg border border-indigo-500/30 bg-zinc-950/90 p-3.5 space-y-3"
                >
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-medium text-zinc-200">
                      Move skill to another scope
                    </span>
                    <span className="text-[11px] text-zinc-500">
                      Current: <span className="capitalize text-zinc-300">{selected.skill.scope}</span>
                    </span>
                  </div>
                  <div className="grid gap-2.5 sm:grid-cols-2">
                    <select
                      value={moveScope}
                      onChange={(e) => setMoveScope(e.target.value as MemoryScope)}
                      className="rounded-lg border border-zinc-800 bg-zinc-900 px-3 py-1.5 text-xs text-zinc-200 outline-none focus:border-indigo-500"
                    >
                      <option value="project">Project</option>
                      <option value="team">Group</option>
                      <option value="private">Personal (Private)</option>
                      <option value="org">Organization</option>
                    </select>

                    {moveScope === "project" && (
                      <select
                        value={moveProjectId}
                        onChange={(e) => setMoveProjectId(e.target.value)}
                        required
                        className="rounded-lg border border-zinc-800 bg-zinc-900 px-3 py-1.5 text-xs text-zinc-200 outline-none focus:border-indigo-500"
                      >
                        {projects.length === 0 ? (
                          <option value="">No projects available</option>
                        ) : (
                          projects.map((p) => (
                            <option key={p.id} value={p.id}>
                              {p.name}
                            </option>
                          ))
                        )}
                      </select>
                    )}

                    {moveScope === "team" && (
                      <select
                        value={moveTeamId}
                        onChange={(e) => setMoveTeamId(e.target.value)}
                        required
                        className="rounded-lg border border-zinc-800 bg-zinc-900 px-3 py-1.5 text-xs text-zinc-200 outline-none focus:border-indigo-500"
                      >
                        {teams.length === 0 ? (
                          <option value="">No groups available</option>
                        ) : (
                          teams.map((t) => (
                            <option key={t.id} value={t.id}>
                              {t.name}
                            </option>
                          ))
                        )}
                      </select>
                    )}
                  </div>

                  {moveError && (
                    <div className="text-xs text-rose-400">{moveError}</div>
                  )}

                  <div className="flex justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setShowMovePanel(false);
                        setMoveError(null);
                      }}
                      className="rounded-md px-2.5 py-1 text-xs text-zinc-400 hover:text-white"
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      disabled={
                        moving ||
                        (moveScope === "project" && !moveProjectId) ||
                        (moveScope === "team" && !moveTeamId)
                      }
                      className="rounded-md bg-indigo-500 px-3 py-1 text-xs font-medium text-white hover:bg-indigo-400 disabled:opacity-50"
                    >
                      {moving ? "Moving..." : "Move Skill"}
                    </button>
                  </div>
                </form>
              )}

              <pre className="max-h-[420px] overflow-auto rounded-lg border border-zinc-800 bg-zinc-950 p-4 font-mono text-xs leading-relaxed text-zinc-200 whitespace-pre-wrap">
                {selected.skill.content}
              </pre>

              {/* Skill Files Section */}
              <div className="border-t border-zinc-800 pt-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 text-xs font-medium text-zinc-300">
                    <FileCode2 className="h-3.5 w-3.5 text-indigo-400" />
                    Skill Files ({selected.files.length})
                  </div>
                  <div className="flex items-center gap-2">
                    <label className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-zinc-700 bg-zinc-950 px-2.5 py-1 text-xs text-zinc-200 hover:bg-zinc-800">
                      <Upload className="h-3.5 w-3.5 text-indigo-400" />
                      Upload File
                      <input
                        type="file"
                        multiple
                        onChange={handleDirectFileUpload}
                        className="hidden"
                      />
                    </label>
                    <button
                      type="button"
                      onClick={() => setShowAddFile((v) => !v)}
                      className="inline-flex items-center gap-1 rounded-md border border-zinc-700 bg-zinc-950 px-2.5 py-1 text-xs text-zinc-200 hover:bg-zinc-800"
                    >
                      <FilePlus2 className="h-3.5 w-3.5 text-indigo-400" />
                      New File
                    </button>
                  </div>
                </div>

                {showAddFile && (
                  <form
                    onSubmit={handleAddSkillFile}
                    className="rounded-lg border border-zinc-800 bg-zinc-950/90 p-3 space-y-2.5"
                  >
                    <input
                      type="text"
                      required
                      value={newFilePath}
                      onChange={(e) => setNewFilePath(e.target.value)}
                      placeholder="Relative path (e.g. scripts/check.sh or references/api.md)"
                      className="w-full rounded-lg border border-zinc-800 bg-zinc-900 px-3 py-1.5 font-mono text-xs text-white outline-none focus:border-indigo-500"
                    />
                    <textarea
                      rows={5}
                      required
                      value={newFileContent}
                      onChange={(e) => setNewFileContent(e.target.value)}
                      placeholder="File content..."
                      className="w-full rounded-lg border border-zinc-800 bg-zinc-900 p-2.5 font-mono text-xs text-zinc-100 outline-none focus:border-indigo-500"
                    />
                    <div className="flex justify-end gap-2">
                      <button
                        type="button"
                        onClick={() => setShowAddFile(false)}
                        className="rounded-md px-2.5 py-1 text-xs text-zinc-400 hover:text-white"
                      >
                        Cancel
                      </button>
                      <button
                        type="submit"
                        className="rounded-md bg-indigo-500 px-3 py-1 text-xs font-medium text-white hover:bg-indigo-400"
                      >
                        Save File
                      </button>
                    </div>
                  </form>
                )}

                {selected.files.length === 0 ? (
                  <div className="rounded-lg border border-dashed border-zinc-800 py-4 text-center text-xs text-zinc-500">
                    No supporting files attached. Upload or create files (scripts, templates,
                    references) to bundle with this skill.
                  </div>
                ) : (
                  <div className="space-y-2">
                    {selected.files.map((file) => {
                      const isExpanded = expandedFileId === file.id;
                      return (
                        <div
                          key={file.id}
                          className="rounded-lg border border-zinc-800 bg-zinc-950/80"
                        >
                          <div className="flex items-center justify-between gap-2 px-3 py-2">
                            <button
                              type="button"
                              onClick={() => setExpandedFileId(isExpanded ? null : file.id)}
                              className="flex min-w-0 flex-1 items-center gap-2 text-left"
                            >
                              <FileCode2 className="h-3.5 w-3.5 shrink-0 text-indigo-400" />
                              <span className="truncate font-mono text-xs text-zinc-200">
                                {file.path}
                              </span>
                              <span className="text-[10px] text-zinc-500">
                                ({file.content.length} chars)
                              </span>
                            </button>
                            <div className="flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => navigator.clipboard.writeText(file.content)}
                                className="rounded p-1 text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200"
                                title="Copy file content"
                              >
                                <Copy className="h-3.5 w-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => handleDeleteSkillFile(file.id)}
                                className="rounded p-1 text-zinc-500 hover:bg-zinc-800 hover:text-rose-400"
                                title="Delete file"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            </div>
                          </div>
                          {isExpanded && (
                            <pre className="max-h-64 overflow-auto border-t border-zinc-800 p-3 font-mono text-xs text-zinc-300 whitespace-pre-wrap">
                              {file.content}
                            </pre>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {selected.versions.length > 0 && (
                <div className="border-t border-zinc-800 pt-3">
                  <div className="mb-2 flex items-center gap-1.5 text-xs font-medium text-zinc-400">
                    <History className="h-3.5 w-3.5" />
                    Version History ({selected.versions.length})
                  </div>
                  <div className="space-y-1.5">
                    {selected.versions.map((v) => (
                      <div
                        key={v.id}
                        className="flex items-center justify-between text-xs text-zinc-400"
                      >
                        <span>
                          <strong className="text-zinc-200">v{v.version}</strong> —{" "}
                          {v.changelog ?? "Updated"}
                        </span>
                        <span className="text-zinc-500">
                          {new Date(v.createdAt).toLocaleString()}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          ) : (
            <div className="flex h-full min-h-[260px] flex-col items-center justify-center rounded-xl border border-dashed border-zinc-800 p-8 text-center text-sm text-zinc-500">
              <BookMarked className="mb-2 h-8 w-8 text-zinc-700" />
              Select a skill to inspect its exact verbatim instructions, or click Upload Skill to
              add a skill file.
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
