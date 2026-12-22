import type { ToolRecord } from "@memonix/shared";
import { redactSecrets } from "../lib/redactor.js";

/**
 * MNX-090: what the MCP tool tools (search_tools, get_tool, upsert_tool) return for a
 * tool integration. Header and env VALUES never leave the server over MCP, whatever the
 * tool's scope (MNX-062): private values are the owner's secrets, and shared values have
 * already been through the redactor. Values show as SECRET_MASK, and the install
 * snippets reference local environment variables instead.
 */
export const SECRET_MASK = "********";

export function maskValues(map: Record<string, string> | undefined): Record<string, string> {
  return Object.fromEntries(Object.keys(map ?? {}).map((k) => [k, SECRET_MASK]));
}

/** Local environment variable a header value is read from, e.g. LINEAR_AUTHORIZATION. */
export function headerEnvVar(slug: string, header: string): string {
  const name = `${slug}_${header}`.toUpperCase().replace(/[^A-Z0-9]+/g, "_").replace(/^_+|_+$/g, "");
  return /^[A-Z_]/.test(name) ? name : `TOOL_${name}`;
}

function envVarName(key: string): string {
  const name = key.toUpperCase().replace(/[^A-Z0-9_]+/g, "_");
  return /^[A-Z_]/.test(name) ? name : `_${name}`;
}

function shellQuote(value: string): string {
  return /^[A-Za-z0-9_@%+=:,./~-]+$/.test(value) ? value : `'${value.replace(/'/g, `'\\''`)}'`;
}

function tomlString(value: string): string {
  return JSON.stringify(value);
}

function tomlKey(key: string): string {
  return /^[A-Za-z0-9_-]+$/.test(key) ? key : JSON.stringify(key);
}

/** Short listing entry for search_tools. */
export function toolSummary(tool: ToolRecord) {
  return {
    id: tool.id,
    name: tool.name,
    slug: tool.slug,
    description: tool.description,
    kind: tool.kind,
    transport: tool.transport,
    scope: tool.scope,
    enabled: tool.enabled,
    approved: Boolean(tool.approvedAt),
    endpoint: tool.endpoint,
    command: tool.command,
    args: tool.args,
    header_names: Object.keys(tool.headers ?? {}),
    env_names: Object.keys(tool.env ?? {}),
    has_script: Boolean(tool.scriptContent),
    tags: tool.tags,
    updated_at: tool.updatedAt,
  };
}

function isMcpServer(tool: ToolRecord): boolean {
  return tool.kind === "mcp_server" && ["http", "sse", "stdio"].includes(tool.transport);
}

/**
 * Per-harness install config. Secret values are replaced by ${VAR} references: the user
 * sets each variable locally (to the full header value for headers).
 */
export function buildInstall(tool: ToolRecord, origin: string) {
  const headerNames = Object.keys(tool.headers ?? {});
  const envNames = Object.keys(tool.env ?? {});
  const headerVars = Object.fromEntries(headerNames.map((h) => [h, headerEnvVar(tool.slug, h)]));
  const envVars = Object.fromEntries(envNames.map((k) => [k, envVarName(k)]));
  const variables = [
    ...headerNames.map((h) => ({ name: headerVars[h], for: `header ${h}`, note: "set to the full header value" })),
    ...envNames.map((k) => ({ name: envVars[k], for: `env ${k}` })),
  ];

  const script = tool.scriptContent
    ? (() => {
        const filename = tool.scriptFilename || `${tool.slug}.py`;
        const dir = `~/.memonix/tools/${tool.slug}`;
        return {
          path: `${dir}/${filename}`,
          download: `mkdir -p ${dir} && curl -fsSL -H "Authorization: Bearer $MEMONIX_API_KEY" "${origin}/api/tools/${tool.id}/script" -o ${dir}/${filename}`,
        };
      })()
    : null;

  if (!isMcpServer(tool)) {
    const headerFlags = headerNames.map((h) => `-H "${h}: \${${headerVars[h]}}"`).join(" ");
    return {
      type: "integration",
      variables,
      script,
      ...(tool.endpoint
        ? { curl: `curl -sS ${headerFlags ? headerFlags + " " : ""}${shellQuote(tool.endpoint)}`.trim() }
        : {}),
      note:
        "Not an MCP server: call the endpoint (or run the script) as its description says. Secret values are not shown over MCP; ask the user for them or read them from the variables listed.",
    };
  }

  const stdio = tool.transport === "stdio";
  const jsonEntry: Record<string, unknown> = stdio
    ? {
        command: tool.command ?? "",
        args: tool.args,
        ...(envNames.length ? { env: Object.fromEntries(envNames.map((k) => [k, `\${${envVars[k]}}`])) } : {}),
      }
    : {
        type: tool.transport,
        url: tool.endpoint ?? "",
        ...(headerNames.length
          ? { headers: Object.fromEntries(headerNames.map((h) => [h, `\${${headerVars[h]}}`])) }
          : {}),
      };

  const claudeCode = stdio
    ? [
        "claude mcp add",
        shellQuote(tool.slug),
        ...envNames.map((k) => `-e ${k}="$${envVars[k]}"`),
        "--",
        shellQuote(tool.command ?? ""),
        ...tool.args.map(shellQuote),
      ].join(" ")
    : [
        `claude mcp add --transport ${tool.transport}`,
        shellQuote(tool.slug),
        shellQuote(tool.endpoint ?? ""),
        ...headerNames.map((h) => `--header "${h}: $${headerVars[h]}"`),
      ].join(" ");

  const codexLines = [`[mcp_servers.${tomlKey(tool.slug)}]`];
  if (stdio) {
    codexLines.push(`command = ${tomlString(tool.command ?? "")}`);
    codexLines.push(`args = [${tool.args.map(tomlString).join(", ")}]`);
    if (envNames.length) {
      codexLines.push(`env_vars = [${envNames.map((k) => tomlString(k)).join(", ")}]`);
    }
  } else {
    codexLines.push(`url = ${tomlString(tool.endpoint ?? "")}`);
    if (headerNames.length) {
      codexLines.push(
        `env_http_headers = { ${headerNames.map((h) => `${tomlKey(h)} = ${tomlString(headerVars[h])}`).join(", ")} }`,
      );
    }
  }

  return {
    type: "mcp_server",
    variables,
    script,
    mcp_json: {
      for: "Claude Code (.mcp.json), Cursor (.cursor/mcp.json), Windsurf, Claude Desktop, Gemini CLI (settings.json)",
      config: { mcpServers: { [tool.slug]: jsonEntry } },
    },
    claude_code: claudeCode,
    codex: { for: "~/.codex/config.toml", config: codexLines.join("\n") },
    vscode: {
      for: ".vscode/mcp.json",
      config: { servers: { [tool.slug]: stdio ? { type: "stdio", ...jsonEntry } : jsonEntry } },
    },
    note: [
      variables.length
        ? "Secret values are not shown over MCP. Set each variable in `variables` locally (ask the user for the values) before starting the harness."
        : null,
      script ? "Run script.download first so the command finds the script." : null,
      tool.enabled ? null : "This tool is disabled in Memonix.",
    ]
      .filter(Boolean)
      .join(" "),
  };
}

/** `config` is free-form JSON stored as given; run the redactor over it on the way out. */
function redactConfig(cfg: Record<string, unknown> | undefined): Record<string, unknown> {
  try {
    return JSON.parse(redactSecrets(JSON.stringify(cfg ?? {})).text) as Record<string, unknown>;
  } catch {
    return {};
  }
}

/** Full get_tool payload: summary, masked headers/env, install config and the script. */
export function toolDetail(tool: ToolRecord, origin: string, includeScript = true) {
  return {
    ...toolSummary(tool),
    headers: maskValues(tool.headers),
    env: maskValues(tool.env),
    config: redactConfig(tool.config),
    install: buildInstall(tool, origin),
    ...(tool.scriptContent
      ? {
          script: {
            filename: tool.scriptFilename || `${tool.slug}.py`,
            runtime: tool.scriptRuntime,
            ...(includeScript ? { content: tool.scriptContent } : {}),
          },
        }
      : {}),
  };
}
