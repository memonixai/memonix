import { describe, expect, it } from "vitest";
import { MemoryScopeInputSchema, SearchScopeInputSchema } from "@memonix/shared";

describe("scope=group alias (MNX-086)", () => {
  it("stores group as team and keeps team working", () => {
    expect(MemoryScopeInputSchema.parse("group")).toBe("team");
    expect(MemoryScopeInputSchema.parse("team")).toBe("team");
    expect(MemoryScopeInputSchema.parse("workspace")).toBe("workspace");
    expect(MemoryScopeInputSchema.optional().default("private").parse(undefined)).toBe("private");
    expect(() => MemoryScopeInputSchema.parse("all")).toThrow();
  });

  it("search accepts group and all", () => {
    expect(SearchScopeInputSchema.parse("group")).toBe("team");
    expect(SearchScopeInputSchema.parse("all")).toBe("all");
    expect(SearchScopeInputSchema.catch("all").parse("nonsense")).toBe("all");
  });
});
