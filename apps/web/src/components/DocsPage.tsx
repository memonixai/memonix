import { useEffect, useState, type MouseEvent, type ReactNode } from "react";
import { ArrowLeft, Check, Copy } from "lucide-react";
import { BrandLogo } from "./BrandLogo";
import { cloud } from "../edition";

interface DocsPageProps {
  onNavigate: (path: string) => void;
  /** Signed-in users get a "Get your API key" link to Settings instead of sign-up. */
  signedIn?: boolean;
}

const SECTIONS: { id: string; label: string; group: string }[] = [
  { id: "quickstart", label: "Quickstart", group: "Get started" },
  { id: "claude-code", label: "Claude Code", group: "Harness guides" },
  { id: "cursor", label: "Cursor", group: "Harness guides" },
  { id: "codex", label: "Codex", group: "Harness guides" },
  { id: "gemini-cli", label: "Gemini CLI", group: "Harness guides" },
  { id: "other-harnesses", label: "Windsurf & others", group: "Harness guides" },
  { id: "agent-instructions", label: "Agent instructions", group: "Harness guides" },
  { id: "mcp-reference", label: "MCP tool reference", group: "Reference" },
  { id: "cli", label: "CLI: push skills & docs", group: "Reference" },
  { id: "scopes", label: "Scopes & workspaces", group: "Reference" },
  { id: "self-host", label: "Self-hosting", group: "Reference" },
  { id: "troubleshooting", label: "Troubleshooting", group: "Help" },
  { id: "faq", label: "FAQ", group: "Help" },
];

const TOKEN_PLACEHOLDER = "<your-api-key>";

function CodeBlock({ code, label }: { code: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  async function copy() {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      /* clipboard unavailable: the text is still selectable */
    }
  }
  return (
    <div className="relative">
      {label && <div className="mb-1 font-mono text-[11px] text-zinc-500">{label}</div>}
      <pre className="overflow-x-auto rounded-lg border border-zinc-800 bg-zinc-900/80 p-3.5 pr-12 font-mono text-xs leading-6 text-indigo-200">
        {code}
      </pre>
      <button
        type="button"
        onClick={copy}
        aria-label="Copy to clipboard"
        className={`absolute right-2 rounded-md border border-zinc-700 bg-zinc-800 p-1.5 text-zinc-300 transition hover:text-white ${label ? "top-7" : "top-2"}`}
      >
        {copied ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
      </button>
    </div>
  );
}

function Section({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section id={id} className="scroll-mt-24 space-y-4 border-b border-zinc-800/70 pb-10">
      <h2 className="text-xl font-semibold tracking-tight text-white sm:text-2xl">
        <a href={`#${id}`} className="hover:underline">
          {title}
        </a>
      </h2>
      {children}
    </section>
  );
}

function C({ children }: { children: ReactNode }) {
  return <code className="rounded bg-zinc-800/80 px-1.5 py-0.5 font-mono text-[0.85em] text-indigo-300">{children}</code>;
}

const TOOLS: { name: string; summary: string; params: string }[] = [
  {
    name: "start_session",
    summary:
      "Call once at the start of every session. Opens a session record (visible under Sessions right away) and returns its session_id, a catalog of what the hub holds (projects, skills, doc titles, tool integrations, counts), the docs, tools, skills, memories and past sessions that match the task (each with its handoff Next: line), and the most recent sessions.",
    params: "harness, task?, repo_url?, session_id?, project?, workspace?, keywords?, match? (any|all)",
  },
  {
    name: "list_projects",
    summary: "List the projects you belong to: slug, name, repo URL, description, and how many skills, docs and memories each holds that you can see.",
    params: "workspace?, limit? (1–200, default 100)",
  },
  {
    name: "create_project",
    summary:
      "Create a project (no repository needed) and become its admin, then pass its slug as project to the write tools. Refused for read-only viewers, at the plan's project cap, or when the slug or repo URL is taken.",
    params: "name, slug?, repo_url?, description?, workspace?",
  },
  {
    name: "search_skills",
    summary:
      "Search workspace, team, project and personal skills (runbooks). Returns names, descriptions, harness tags and versions, never the body.",
    params: "query, project?, workspace?",
  },
  {
    name: "get_skill",
    summary: "Return the exact, verbatim content of a skill by name or slug. Never summarized.",
    params: "name",
  },
  {
    name: "upsert_skill",
    summary:
      "Create or update a versioned skill with verbatim markdown. Workspace-scoped skills can only be changed by workspace admins.",
    params: "name, description, content, project?, team?, workspace?, repo_url?, harness_tags?, tags?, changelog?, files? ([{ path, content, mime_type? }])",
  },
  {
    name: "move_skill",
    summary:
      "Move a skill between private, team, project and workspace scope without resending it. The version stays the same; only workspace admins can move skills into or out of workspace scope.",
    params: "name, scope (private | team | project | workspace), project?, team?, workspace?",
  },
  {
    name: "add_skill_file",
    summary: "Attach a script, template or reference to a skill, or replace the file at that path. get_skill returns attached files.",
    params: "skill, path, content, mime_type?",
  },
  {
    name: "delete_skill_file",
    summary: "Remove an attached file from a skill by its path or file ID.",
    params: "skill, path",
  },
  {
    name: "search_tools",
    summary:
      "Find the team's tool integrations (MCP servers and HTTP integrations). Returns kind, transport, endpoint or command and the names of the headers and env vars each needs, never their values.",
    params: "query?, kind? (mcp_server | integration), scope?, project?, workspace?, enabled?, limit?",
  },
  {
    name: "get_tool",
    summary:
      "Get a tool by name, slug or ID with the config to install it in Claude Code, Cursor, Codex, VS Code and other harnesses, plus the script for script tools. Secret values show as ******** and the config reads them from local environment variables.",
    params: "tool, include_script?",
  },
  {
    name: "upsert_tool",
    summary:
      "Register or update a tool integration. Pass id to update; otherwise a tool with the same name and scope is updated or a new one created. Header/env values stay encrypted for private tools and are redacted in shared scopes; ******** keeps the stored value.",
    params: "id?, name, description?, kind?, transport?, endpoint?, command?, args?, script_filename?, script_runtime?, script_content?, headers?, env?, config?, enabled?, tags?, scope?, project?, workspace?",
  },
  {
    name: "delete_tool",
    summary: "Delete a tool integration by name, slug or ID. Workspace tools need a workspace admin.",
    params: "tool",
  },
  {
    name: "search_docs",
    summary: "Hybrid search (full-text + vector + rerank) over specs, architecture docs and indexed code, with citations.",
    params: "query, project?, workspace?, tier? (core | spec | code | runbook | reference), top_k? (1–20, default 6)",
  },
  {
    name: "ingest_document",
    summary: "Index a markdown or text document into the RAG store with heading-aware chunking, or pass url and the server fetches a public page or file (.html .pdf .epub .docx .md .txt) itself. Private and internal addresses are refused. Re-ingesting the same source_uri replaces it.",
    params: "title (required with content), content | url, source_uri?, project?, repo_url?, tier?, scope?, workspace?",
  },
  {
    name: "upload_url",
    summary: "Get a one-time upload URL and token (valid 15 minutes, one POST) and a ready curl command, so a large local file (a book, a PDF, a SKILL.md) goes straight to /api/docs/upload or /api/skills/upload instead of through the model.",
    params: "target? (docs | skills, default docs), title?, tier?, name?, description?, scope?, project?, repo_url?, workspace?, ttl_seconds? (60–3600)",
  },
  {
    name: "search_memory",
    summary: "Search facts, decisions, gotchas and preferences across every scope you can see.",
    params: "query?, scope? (all | private | project | team | workspace | org, default all), kind?, project?, workspace?, limit? (1–30)",
  },
  {
    name: "save_memory",
    summary: "Save a fact, decision, gotcha or preference. Secrets are redacted automatically in every scope.",
    params: "content, scope? (default private), kind? (fact | decision | gotcha | preference), project?, workspace?, repo_url?, tags?",
  },
  {
    name: "list_memories",
    summary: "List memories newest first with paging, each with its id. Pass deleted=true to list recently deleted memories.",
    params: "scope? (default all), kind?, project?, workspace?, harness?, deleted?, limit? (1–50, default 20), offset? (use next_offset)",
  },
  {
    name: "update_memory",
    summary:
      "Fix a stale or wrong memory by id: new content, kind, scope or tags. Your own memories, workspace memories as a workspace admin, any memory as an org admin.",
    params: "id, content?, kind?, scope?, tags?, harness?, session_id? (recorded in the activity log)",
  },
  {
    name: "delete_memory",
    summary: "Soft-delete a memory by id. It leaves search at once and can be restored (restore_memory, or Recently deleted in the web UI).",
    params: "id, harness?, session_id?",
  },
  {
    name: "restore_memory",
    summary: "Bring back a memory removed with delete_memory.",
    params: "id, harness?, session_id?",
  },
  {
    name: "log_conversation",
    summary:
      "Save a session's title, summary and transcript under the same session_id. Each call replaces the previous copy, so calling it repeatedly is safe.",
    params: "session_id, title, summary?, transcript?, harness?, scope? (default private), project?, workspace?, repo_url?",
  },
  {
    name: "search_conversations",
    summary:
      "Full-text search over logged sessions (title, summary, transcript), newest first; omit query to list recent sessions. With keywords it works like grep: exact matches for task IDs, file paths or error text, with the matching lines.",
    params: "query?, keywords?, match? (any|all), regex?, max_snippets?, project?, workspace?, limit? (1–50, default 10)",
  },
  {
    name: "get_conversation",
    summary: "Return the full transcript of a logged session.",
    params: "session_id",
  },
];

const FAQ: { q: string; a: ReactNode }[] = [
  {
    q: "Which harnesses work with Memonix AI?",
    a: (
      <>
        Any harness that speaks MCP over Streamable HTTP with custom headers: Claude Code, Cursor, Codex, Gemini CLI,
        Windsurf, Antigravity and others. There is nothing to install besides the MCP config.
      </>
    ),
  },
  {
    q: "Do I have to tell my agent to use it?",
    a: (
      <>
        No. Memonix AI sends its instructions to every harness when it connects, so agents call{" "}
        <C>start_session</C> and <C>log_conversation</C> on their own. Adding the short block from{" "}
        <a href="#agent-instructions" className="text-indigo-400 hover:underline">
          Agent instructions
        </a>{" "}
        to your AGENTS.md / CLAUDE.md makes it more reliable.
      </>
    ),
  },
  {
    q: "Who can see my sessions and memories?",
    a: (
      <>
        Memories and sessions are <strong className="text-zinc-100">private</strong> by default. Anything you put in a
        project, team, workspace or org scope is visible to members of that scope, and secrets (API keys, tokens,
        passwords) are redacted before they are stored there. Sessions logged with a workspace key are visible to that
        workspace's admins.
      </>
    ),
  },
  {
    q: "Do you train models on my data?",
    a: (
      <>
        No. We use an embeddings API only to index documents you upload for search. See the{" "}
        <a href="/privacy" className="text-indigo-400 hover:underline">
          Privacy Policy
        </a>{" "}
        and{" "}
        <a href="/subprocessors" className="text-indigo-400 hover:underline">
          Subprocessors
        </a>
        .
      </>
    ),
  },
  {
    q: "I'm in several workspaces. Which one does my agent use?",
    a: (
      <>
        Each API key belongs to one workspace. Create a key per workspace under Settings → MCP API keys and use the
        right key in each project's MCP config. Agents using a key can't see your other workspaces.
      </>
    ),
  },
  {
    q: "What happens when I hit a plan limit?",
    a: (
      <>
        Writes that would go over the limit return a clear error (HTTP 402 on the REST API, a readable message in
        MCP) that tells you which limit was hit. Settings shows your usage, and we email you at 80%
        and 100%. See{" "}
        <a href="/pricing" className="text-indigo-400 hover:underline">
          Pricing
        </a>{" "}
        for each plan's limits.
      </>
    ),
  },
  {
    q: "How do I get help?",
    a: (
      <>
        Use the Help button in the dashboard or email{" "}
        <a href="mailto:support@memonix.dev" className="text-indigo-400 hover:underline">
          support@memonix.dev
        </a>
        . For privacy or data requests write to{" "}
        <a href="mailto:privacy@memonix.dev" className="text-indigo-400 hover:underline">
          privacy@memonix.dev
        </a>
        ; security reports go to{" "}
        <a href="mailto:security@memonix.dev" className="text-indigo-400 hover:underline">
          security@memonix.dev
        </a>
        .
      </>
    ),
  },
];

export function DocsPage({ onNavigate, signedIn = false }: DocsPageProps) {
  const origin = typeof window !== "undefined" ? window.location.origin : "https://memonix.dev";
  const mcpUrl = `${origin}/mcp`;
  const [active, setActive] = useState<string>(SECTIONS[0].id);

  useEffect(() => {
    const prev = document.title;
    document.title = "Docs — Memonix AI";
    // Honor a deep link like /docs#cursor after the page renders.
    const hash = window.location.hash.slice(1);
    if (hash) requestAnimationFrame(() => document.getElementById(hash)?.scrollIntoView());
    return () => {
      document.title = prev;
    };
  }, []);

  useEffect(() => {
    if (typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      (entries) => {
        const visible = entries.filter((e) => e.isIntersecting).sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top);
        if (visible[0]) setActive(visible[0].target.id);
      },
      { rootMargin: "-80px 0px -60% 0px" },
    );
    for (const s of SECTIONS) {
      const el = document.getElementById(s.id);
      if (el) observer.observe(el);
    }
    return () => observer.disconnect();
  }, []);

  function handleNav(e: MouseEvent<HTMLAnchorElement>, path: string) {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
    e.preventDefault();
    onNavigate(path);
  }

  const keyLink = signedIn ? (
    <a href="/app?tab=settings" className="text-indigo-400 hover:underline">
      Settings → MCP API keys
    </a>
  ) : (
    <a href="/auth" onClick={(e) => handleNav(e, "/auth")} className="text-indigo-400 hover:underline">
      sign up (free)
    </a>
  );

  const jsonConfig = JSON.stringify(
    { mcpServers: { memonix: { url: mcpUrl, headers: { Authorization: `Bearer ${TOKEN_PLACEHOLDER}` } } } },
    null,
    2,
  );
  const geminiConfig = JSON.stringify(
    { mcpServers: { memonix: { httpUrl: mcpUrl, headers: { Authorization: `Bearer ${TOKEN_PLACEHOLDER}` } } } },
    null,
    2,
  );
  const windsurfConfig = JSON.stringify(
    { mcpServers: { memonix: { serverUrl: mcpUrl, headers: { Authorization: `Bearer ${TOKEN_PLACEHOLDER}` } } } },
    null,
    2,
  );
  const claudeAdd = `claude mcp add --transport http memonix ${mcpUrl} \\\n  --header "Authorization: Bearer ${TOKEN_PLACEHOLDER}"`;
  const codexToml = `[mcp_servers.memonix]\nurl = "${mcpUrl}"\nbearer_token_env_var = "MEMONIX_API_KEY"`;
  const hookInstall = `mkdir -p ~/.memonix && curl -fsSL ${origin}/integrations/memonix-hook.mjs -o ~/.memonix/memonix-hook.mjs`;
  const hookSettings = JSON.stringify(
    {
      hooks: {
        SessionStart: [{ hooks: [{ type: "command", command: 'node "$HOME/.memonix/memonix-hook.mjs" start', timeout: 10 }] }],
        UserPromptSubmit: [{ hooks: [{ type: "command", command: 'node "$HOME/.memonix/memonix-hook.mjs" prompt', timeout: 5 }] }],
        Stop: [{ hooks: [{ type: "command", command: 'node "$HOME/.memonix/memonix-hook.mjs" sync', timeout: 30 }] }],
        SessionEnd: [{ hooks: [{ type: "command", command: 'node "$HOME/.memonix/memonix-hook.mjs" sync', timeout: 30 }] }],
      },
    },
    null,
    2,
  );
  const agentsMd = `## Memonix AI (team memory)

- Call \`start_session\` once before answering the first request; keep the session_id.
- Before non-trivial work: \`search_skills\` → \`get_skill\` (follow it verbatim),
  \`search_memory\`, \`search_conversations\`, \`search_docs\`.
- When the user moves to a new topic, run \`search_skills\` and \`search_memory\` for it again.
- Save durable decisions and gotchas with \`save_memory\` (scope: project or team).
- After each finished task: \`log_conversation\` with the same session_id.`;
  const cursorRule = `---
description: Memonix AI team memory
alwaysApply: true
---

${agentsMd}`;
  const curlCheck = `curl -s ${mcpUrl} \\
  -H "Authorization: Bearer ${TOKEN_PLACEHOLDER}" \\
  -H "Content-Type: application/json" \\
  -H "Accept: application/json, text/event-stream" \\
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'`;

  const groups = Array.from(new Set(SECTIONS.map((s) => s.group)));

  return (
    <div className="min-h-screen bg-zinc-950 text-zinc-100">
      <header className="sticky top-0 z-30 border-b border-zinc-800/80 bg-zinc-950/85 backdrop-blur-md">
        <div className="mx-auto flex max-w-6xl items-center justify-between px-4 py-3.5 sm:px-6">
          <a href="/" onClick={(e) => handleNav(e, "/")} className="flex items-center gap-3 transition hover:opacity-90">
            <BrandLogo size="sm" />
            <span className="rounded-md border border-zinc-800 px-2 py-0.5 text-xs text-zinc-400">Docs</span>
          </a>
          <div className="flex items-center gap-2">
            <a
              href={signedIn ? "/app" : "/auth"}
              onClick={(e) => handleNav(e, signedIn ? "/app" : "/auth")}
              className="hidden rounded-lg bg-indigo-500 px-3 py-1.5 text-xs font-medium text-white transition hover:bg-indigo-400 sm:inline-flex"
            >
              {signedIn ? "Open dashboard" : "Get started free"}
            </a>
            <a
              href="/"
              onClick={(e) => handleNav(e, "/")}
              className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-900/70 px-3 py-1.5 text-xs font-medium text-zinc-300 transition hover:border-zinc-700 hover:text-white"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              Home
            </a>
          </div>
        </div>
      </header>

      <div className="mx-auto flex max-w-6xl gap-10 px-4 py-10 sm:px-6 sm:py-14">
        <aside className="hidden w-52 shrink-0 lg:block">
          <nav aria-label="Docs sections" className="sticky top-24 space-y-5 text-sm">
            {groups.map((g) => (
              <div key={g}>
                <div className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-zinc-500">{g}</div>
                <ul className="space-y-0.5">
                  {SECTIONS.filter((s) => s.group === g).map((s) => (
                    <li key={s.id}>
                      <a
                        href={`#${s.id}`}
                        className={`block rounded-md px-2 py-1 transition ${
                          active === s.id ? "bg-indigo-500/15 text-indigo-300" : "text-zinc-400 hover:text-zinc-100"
                        }`}
                      >
                        {s.label}
                      </a>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </nav>
        </aside>

        <main className="min-w-0 flex-1">
          <header className="mb-10 border-b border-zinc-800 pb-8">
            <h1 className="text-3xl font-bold tracking-tight text-white sm:text-4xl">Memonix AI docs</h1>
            <p className="mt-3 max-w-2xl text-sm leading-7 text-zinc-400">
              Memonix AI gives every coding agent your team's skills, decisions and past sessions over one MCP endpoint.
              Connect a harness in two minutes, then let your agents read and write shared memory.
            </p>
            <nav aria-label="Docs sections" className="mt-5 flex flex-wrap gap-2 lg:hidden">
              {SECTIONS.map((s) => (
                <a
                  key={s.id}
                  href={`#${s.id}`}
                  className="rounded-lg border border-zinc-800 bg-zinc-900/60 px-3 py-1 text-xs text-zinc-400 hover:text-zinc-100"
                >
                  {s.label}
                </a>
              ))}
            </nav>
          </header>

          <article className="space-y-10 text-sm leading-7 text-zinc-300">
            <Section id="quickstart" title="Quickstart">
              <ol className="list-decimal space-y-3 pl-5">
                <li>
                  <strong className="text-zinc-100">Get an API key.</strong> {signedIn ? "Open" : "First"} {keyLink}
                  {signedIn ? "" : ", then open Settings → MCP API keys"} and click <em>Generate</em>. Copy the key: it is
                  shown once.
                </li>
                <li>
                  <strong className="text-zinc-100">Add the MCP server to your harness.</strong> The endpoint is{" "}
                  <C>{mcpUrl}</C> (Streamable HTTP) and the key goes in an{" "}
                  <C>Authorization: Bearer &lt;key&gt;</C> header. Most harnesses accept this JSON; the per-harness
                  guides below show the exact file.
                  <div className="mt-3">
                    <CodeBlock code={jsonConfig} />
                  </div>
                </li>
                <li>
                  <strong className="text-zinc-100">Restart the harness and ask something.</strong> On connect, Memonix
                  AI tells the agent to call <C>start_session</C> first. The session appears under{" "}
                  <em>Sessions</em> in the dashboard right away.
                </li>
                <li>
                  <strong className="text-zinc-100">Give it something to remember.</strong> Add a skill (a runbook
                  written as markdown) under <em>Skills</em>, upload a spec under <em>Docs</em>, or just tell your agent
                  “save this as a team decision”.
                </li>
              </ol>
              <p>
                Keep the server name <C>memonix</C>. The optional Claude Code hook and the built-in agent instructions
                look for it.
              </p>
            </Section>

            <Section id="claude-code" title="Claude Code">
              <p>Add the server from the terminal (use <C>--scope user</C> to make it available in every project):</p>
              <CodeBlock code={claudeAdd} />
              <p>
                Or commit a <C>.mcp.json</C> at the repo root with the JSON from the Quickstart. Keep real keys out of
                git: Claude Code expands <C>{"${MEMONIX_API_KEY}"}</C> in <C>.mcp.json</C>, so you can write{" "}
                <C>{'"Authorization": "Bearer ${MEMONIX_API_KEY}"'}</C> and export the variable in your shell.
              </p>
              <p>
                Run <C>/mcp</C> inside Claude Code to check that <C>memonix</C> shows as connected.
              </p>
              <h3 className="pt-2 font-semibold text-zinc-100">Optional: automatic context and transcripts with the hook</h3>
              <p>
                The hook calls <C>start_session</C> before your first prompt, looks up the skills, memories, docs and
                tools that match each new prompt and adds them to the model's context, and uploads the exact transcript
                after every reply. Nothing depends on the model remembering to search. The prompt lookup is skipped for
                short prompts and slash commands, names each item once per session, gives up after 1.5 s, and never
                blocks the prompt. Turn it off or change its token budget under <em>Settings</em>. Download it once:
              </p>
              <CodeBlock code={hookInstall} />
              <p>
                Then add this to <C>~/.claude/settings.json</C>. It only runs in projects where a <C>memonix</C> MCP
                server is configured:
              </p>
              <CodeBlock code={hookSettings} />
            </Section>

            <Section id="cursor" title="Cursor">
              <p>
                Put the Quickstart JSON in <C>.cursor/mcp.json</C> in your project, or in <C>~/.cursor/mcp.json</C> to
                use it everywhere:
              </p>
              <CodeBlock code={jsonConfig} label=".cursor/mcp.json" />
              <p>
                Open <em>Cursor Settings → MCP</em> and check that <C>memonix</C> has a green dot and lists its tools.
                Agent mode calls the tools; Ask mode doesn't.
              </p>
              <p>
                Cursor has no prompt hook, so a rule asks the agent to search instead. Save this as{" "}
                <C>.cursor/rules/memonix.mdc</C>; <C>alwaysApply</C> puts it in every request:
              </p>
              <CodeBlock code={cursorRule} label=".cursor/rules/memonix.mdc" />
            </Section>

            <Section id="codex" title="Codex">
              <p>
                Codex reads MCP servers from <C>~/.codex/config.toml</C>. Keep the key in an environment variable:
              </p>
              <CodeBlock code={codexToml} label="~/.codex/config.toml" />
              <CodeBlock code={`export MEMONIX_API_KEY=${TOKEN_PLACEHOLDER}`} />
              <p>
                Start <C>codex</C> and run <C>/mcp</C> to see the server and its tools. Codex also reads{" "}
                <C>AGENTS.md</C>, so add the block from{" "}
                <a href="#agent-instructions" className="text-indigo-400 hover:underline">
                  Agent instructions
                </a>{" "}
                there.
              </p>
            </Section>

            <Section id="gemini-cli" title="Gemini CLI">
              <p>
                Add the server to <C>~/.gemini/settings.json</C> (or <C>.gemini/settings.json</C> in a project). Gemini
                CLI uses <C>httpUrl</C> for Streamable HTTP servers:
              </p>
              <CodeBlock code={geminiConfig} label="~/.gemini/settings.json" />
              <p>
                Run <C>/mcp</C> in Gemini CLI to list the connected servers. Put the agent instructions in{" "}
                <C>GEMINI.md</C>.
              </p>
            </Section>

            <Section id="other-harnesses" title="Windsurf, Antigravity and other harnesses">
              <p>
                Windsurf reads <C>~/.codeium/windsurf/mcp_config.json</C> and uses <C>serverUrl</C>:
              </p>
              <CodeBlock code={windsurfConfig} label="~/.codeium/windsurf/mcp_config.json" />
              <p>
                Any other harness works if it supports remote MCP servers over Streamable HTTP with a custom header:
                point it at <C>{mcpUrl}</C> and send <C>Authorization: Bearer &lt;key&gt;</C>. Harnesses that only
                speak stdio can use a bridge such as <C>npx mcp-remote</C>.
              </p>
            </Section>

            <Section id="agent-instructions" title="Agent instructions (AGENTS.md / CLAUDE.md)">
              <p>
                Memonix AI already sends its workflow to every harness when it connects. Adding it to your repo's
                instruction file makes agents follow it more reliably. In harnesses without a prompt hook (Codex,
                Cursor, Gemini CLI, Windsurf), this file is what asks the agent to search before each new topic.
                Paste this into <C>AGENTS.md</C>, <C>CLAUDE.md</C> or <C>GEMINI.md</C>:
              </p>
              <CodeBlock code={agentsMd} />
            </Section>

            <Section id="mcp-reference" title="MCP tool reference">
              <p>
                All tools are available on <C>POST {mcpUrl}</C>. Optional parameters are marked with <C>?</C>.{" "}
                <C>project</C> and <C>workspace</C> take a slug or ID; passing <C>repo_url</C> creates the project
                automatically the first time.
              </p>
              <div className="space-y-3">
                {TOOLS.map((t) => (
                  <div key={t.name} className="rounded-lg border border-zinc-800 bg-zinc-900/50 p-4">
                    <div className="font-mono text-sm font-semibold text-indigo-300">{t.name}</div>
                    <p className="mt-1 text-zinc-300">{t.summary}</p>
                    <p className="mt-1 font-mono text-xs text-zinc-500">{t.params}</p>
                  </div>
                ))}
              </div>
            </Section>

            <Section id="cli" title="CLI: push skills and docs">
              <p>
                The <code className="font-mono text-indigo-200">memonix</code> CLI uploads folders of agent skills and
                docs with an API token, and pulls skills back. It needs Node 20 or newer and has no dependencies.
              </p>
              <CodeBlock
                code={`export MEMONIX_TOKEN=${TOKEN_PLACEHOLDER}\nnpx memonix push skills ./.agents/skills --scope project --project my-app\nnpx memonix push docs ./docs --project my-app --tier reference\nnpx memonix pull skills ./skills --project my-app`}
              />
              <ul className="list-disc space-y-2 pl-5">
                <li>
                  <strong className="text-zinc-100">push skills</strong>: each folder holding a{" "}
                  <code className="font-mono">SKILL.md</code> becomes one skill, with its scripts and references. Name
                  and description come from the frontmatter.
                </li>
                <li>
                  <strong className="text-zinc-100">push docs</strong>: each <code className="font-mono">.md</code> or{" "}
                  <code className="font-mono">.pdf</code> (more with <code className="font-mono">--ext</code>) becomes a
                  searchable doc, keyed by its path. <code className="font-mono">--prune</code> removes docs whose file
                  was deleted.
                </li>
                <li>
                  Re-running is safe: unchanged skills get no new version and unchanged files aren't uploaded.{" "}
                  <code className="font-mono">--dry-run</code> shows what would change. Files ignored by{" "}
                  <code className="font-mono">.gitignore</code> are never pushed.
                </li>
                <li>
                  Self-hosting? Add <code className="font-mono">--url https://your-host</code> (or set{" "}
                  <code className="font-mono">MEMONIX_URL</code>). In CI, run the same commands with the token in a
                  secret.
                </li>
              </ul>
            </Section>

            <Section id="scopes" title="Scopes and workspaces">
              <ul className="list-disc space-y-2 pl-5">
                <li>
                  <strong className="text-zinc-100">private</strong>: only you. The default for memories and sessions.
                </li>
                <li>
                  <strong className="text-zinc-100">project</strong>: everyone with access to the project (usually a
                  repo).
                </li>
                <li>
                  <strong className="text-zinc-100">team</strong>: members of a group in your workspace.
                </li>
                <li>
                  <strong className="text-zinc-100">workspace</strong> / <strong className="text-zinc-100">org</strong>:
                  everyone in the workspace. Only workspace admins can change workspace-scoped skills.
                </li>
              </ul>
              <p>
                Each API key belongs to one workspace, and an agent using it only sees that workspace. Secrets are
                redacted automatically before anything is stored, in every scope.
              </p>
            </Section>

            <Section id="self-host" title="Self-hosting">
              <p>
                The Memonix AI core is open source under Apache-2.0 at{" "}
                <a
                  href="https://github.com/memonixai/memonix"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-indigo-400 hover:underline"
                >
                  github.com/memonixai/memonix
                </a>
                . It runs as a single container next to Postgres with pgvector, anywhere Docker runs: AWS, GCP, Azure,
                Kubernetes or on-prem.
              </p>
              <ol className="list-decimal space-y-2 pl-5">
                <li>
                  Clone the repository (<C>git clone https://github.com/memonixai/memonix</C>). The Community edition
                  needs no key. For more than one workspace or 10 users with the full admin layer, request a license
                  from the{" "}
                  <a href="/pricing" onClick={(e) => handleNav(e, "/pricing")} className="text-indigo-400 hover:underline">
                    pricing page
                  </a>{" "}
                  (Self-hosted plan) or email{" "}
                  <a href="mailto:sales@memonix.dev" className="text-indigo-400 hover:underline">
                    sales@memonix.dev
                  </a>
                  .
                </li>
                <li>
                  Set the environment in <C>.env</C>: <C>APP_ORIGIN</C> (your public URL),{" "}
                  <C>SESSION_SECRET</C> and <C>ENCRYPTION_KEY</C> (long random strings), <C>DATABASE_URL</C>, <C>MEMONIX_LICENSE</C> if you have one, and optionally{" "}
                  <C>EMBEDDING_PROVIDER=openai</C> with <C>OPENAI_API_KEY</C> for document search (the default{" "}
                  <C>local</C> provider needs no external API).
                </li>
                <li>
                  Start it and put it behind TLS (Caddy, nginx or your load balancer):
                  <div className="mt-2">
                    <CodeBlock code="docker compose up -d" />
                  </div>
                </li>
                <li>
                  Sign in, create API keys, and point your harnesses at <C>https://&lt;your-host&gt;/mcp</C>. The
                  harness guides above work unchanged.
                </li>
              </ol>
              <p>
                Back up the Postgres volume like any other database (<C>pg_dump</C> on a schedule). Self-hosted
                instances never expose the founder admin console.
              </p>
            </Section>

            <Section id="troubleshooting" title="Troubleshooting">
              <p>Check the endpoint and your key directly. A working key returns the tool list:</p>
              <CodeBlock code={curlCheck} />
              <dl className="space-y-3">
                {[
                  [
                    "401 Unauthorized",
                    "The key is wrong, revoked, or was copied with extra spaces. The header must be exactly “Authorization: Bearer <key>”. Generate a new key in Settings if you lost it: keys are shown once.",
                  ],
                  [
                    "The agent sees the wrong skills or memories",
                    "Each key belongs to one workspace. Check which workspace you created the key in (Settings shows keys for the active workspace) and use that workspace's key in this project.",
                  ],
                  [
                    "429 Too Many Requests",
                    "You hit a rate limit. Wait for the Retry-After seconds in the response. Agents that loop on a tool call are the usual cause.",
                  ],
                  [
                    "Plan limit reached",
                    "Writes over your plan's limit are refused with a message naming the limit. Delete old items or upgrade in Settings → Billing.",
                  ],
                  [
                    "413 Payload Too Large",
                    "The document or transcript is over the size limit. Split large documents before ingest_document, and keep transcripts under 2 MB.",
                  ],
                  [
                    "Tools don't show up",
                    "Restart the harness after editing its config, check the JSON is valid, and make sure you used the field your harness expects (url, httpUrl or serverUrl). In Cursor, use Agent mode.",
                  ],
                  [
                    "Sessions don't appear",
                    "The agent didn't call start_session. Add the Agent instructions block to AGENTS.md / CLAUDE.md, or install the Claude Code hook.",
                  ],
                ].map(([term, desc]) => (
                  <div key={term} className="rounded-lg border border-zinc-800 bg-zinc-900/50 p-4">
                    <dt className="font-semibold text-zinc-100">{term}</dt>
                    <dd className="mt-1 text-zinc-400">{desc}</dd>
                  </div>
                ))}
              </dl>
              <p>
                Still stuck? Email{" "}
                <a href="mailto:support@memonix.dev" className="text-indigo-400 hover:underline">
                  support@memonix.dev
                </a>{" "}
                with your harness, its version and the error.
              </p>
            </Section>

            <Section id="faq" title="FAQ">
              <div className="space-y-5">
                {FAQ.map((f) => (
                  <div key={f.q}>
                    <h3 className="font-semibold text-zinc-100">{f.q}</h3>
                    <p className="mt-1 text-zinc-400">{f.a}</p>
                  </div>
                ))}
              </div>
            </Section>
          </article>
        </main>
      </div>

      {cloud.SiteFooter && <cloud.SiteFooter onNavigate={onNavigate} />}
    </div>
  );
}
