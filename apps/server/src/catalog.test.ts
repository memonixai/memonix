import { describe, expect, it } from "vitest";
import { capCatalog, type CatalogData } from "./mcp/catalog.js";
import { extractNextLine, toAnyWordQuery } from "./services/sessionSearch.js";

describe("MNX-091 catalog cap and session helpers", () => {
  const data = (n: number): CatalogData => ({
    projects: [{ id: "prj_1", slug: "core", name: "Core" }],
    skills: Array.from({ length: n }, (_, i) => ({
      slug: `skill-${i}`,
      description: `Does thing number ${i} in a reasonably descriptive way.`,
      scope: "team",
    })),
    docs: Array.from({ length: n }, (_, i) => ({ id: `doc_${i}`, title: `Doc ${i}`, tier: i % 2 ? "spec" : "runbook", project: "core" })),
    tools: Array.from({ length: n }, (_, i) => ({
      id: `tool_${i}`,
      name: `Tool ${i}`,
      description: "An MCP server.",
      kind: "mcp_server",
      scope: "org",
      enabled: true,
    })),
    counts: { projects: 1, skills: n + 7, docs: n, tools: n, memories: 3, sessions: 9 },
  });

  it("keeps everything when small, and says nothing more", () => {
    const c = capCatalog(data(2));
    expect(c.skills).toHaveLength(2);
    expect(c.tools).toHaveLength(2);
    expect(c.docs.core.runbook).toEqual(["Doc 0"]);
    expect(c.docs.core.spec).toEqual(["Doc 1"]);
    // 7 skills exist beyond the loaded page.
    expect(c.more).toBe("7 more skills (search_skills).");
  });

  it("stays under the byte cap and names what was left out", () => {
    const c = capCatalog(data(200));
    expect(JSON.stringify(c).length).toBeLessThanOrEqual(4096);
    expect(c.projects).toHaveLength(1);
    expect(c.skills.length).toBeGreaterThan(0);
    expect(c.more).toMatch(/more skills \(search_skills\)/);
    expect(c.more).toMatch(/more docs \(search_docs\)/);
    expect(c.counts.skills).toBe(207);
  });

  it("extracts the latest handoff Next: line", () => {
    expect(extractNextLine("Did A.\nNext: do B\nmore\n**Next:** do C")).toBe("do C");
    expect(extractNextLine("", "…\n- Next step: wire the hook\n")).toBe("wire the hook");
    expect(extractNextLine("no handoff here", "nothing")).toBeNull();
    expect(extractNextLine("Next: summary wins", "Next: transcript")).toBe("summary wins");
  });

  it("builds an any-word query", () => {
    expect(toAnyWordQuery("Fix the flaky login test, MNX-054!")).toBe("fix or the or flaky or login or test or mnx or 054");
    expect(toAnyWordQuery("a or b")).toBeNull();
  });
});
