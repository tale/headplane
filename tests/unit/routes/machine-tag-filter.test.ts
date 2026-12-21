import { describe, expect, test } from "vitest";

import { UNTAGGED, matchesTagFilter, tagFilterOptions } from "~/routes/machines/tag-filter";

describe("machines Tag filter", () => {
  test("(no tag) leads the tags in use when some machines have none", () => {
    const nodes = [{ tags: ["tag:web"] }, { tags: [] }, { tags: ["tag:db", "tag:web"] }];
    expect(tagFilterOptions(nodes)).toEqual([
      { value: UNTAGGED, label: "(no tag)" },
      { value: "tag:db", label: "tag:db" },
      { value: "tag:web", label: "tag:web" },
    ]);
  });

  test("no (no tag) option when every machine is tagged", () => {
    expect(tagFilterOptions([{ tags: ["tag:web"] }]).map((o) => o.value)).toEqual(["tag:web"]);
  });

  test("no options at all when no machine has a tag", () => {
    expect(tagFilterOptions([{ tags: [] }, { tags: [""] }, {}])).toEqual([]);
  });

  test("(no tag) matches machines without a tag, and only those", () => {
    expect(matchesTagFilter([], UNTAGGED)).toBe(true);
    expect(matchesTagFilter(undefined, UNTAGGED)).toBe(true);
    expect(matchesTagFilter([""], UNTAGGED)).toBe(true);
    expect(matchesTagFilter(["tag:web"], UNTAGGED)).toBe(false);
  });

  test("a tag matches machines carrying it; no filter matches all", () => {
    expect(matchesTagFilter(["tag:db", "tag:web"], "tag:web")).toBe(true);
    expect(matchesTagFilter([], "tag:web")).toBe(false);
    expect(matchesTagFilter([], null)).toBe(true);
  });

  test("the (no tag) value can never be a real Headscale tag", () => {
    expect(UNTAGGED.startsWith("tag:")).toBe(false);
  });
});
