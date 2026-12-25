import { expect, test } from "vitest";

import { allows, changeScope, covers, parseGrants, personalGrants } from "~/server/web/scopes";

test("read-all does not widen owner-only actions or imply access to other resources", () => {
  const grants = changeScope(personalGrants, "devices.read", "all");
  expect(allows(grants, "devices.read")).toBe(true);
  expect(allows(grants, "devices.rename")).toBe(false);
  expect(allows(grants, "devices.rename", true)).toBe(true);
  expect(allows(grants, "keys.read")).toBe(false);
  expect(covers(personalGrants, grants)).toBe(false);
  expect(covers(grants, personalGrants)).toBe(true);
});

test("the editor maintains dependencies and the server rejects inconsistent submissions", () => {
  const tags = changeScope({}, "devices.tags", "all");
  expect(tags["devices.read"]).toBe("all");
  expect(changeScope(tags, "devices.read", "own")).toEqual({ "devices.read": "own" });
  expect(parseGrants(["devices.read:own", "devices.delete:all"])).toBeUndefined();
  expect(parseGrants(["dns.read:own"])).toBeUndefined();
  expect(parseGrants(["keys.create:all"])).toBeUndefined();
  expect(parseGrants(["keys.create:own"])).toEqual({ "keys.create": "own" });
  expect(parseGrants(["owner:all"])).toBeUndefined();
  expect(parseGrants(["users.read:own", "users.read:all"])).toBeUndefined();
});
