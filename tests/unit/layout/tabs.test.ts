import { describe, expect, test } from "vitest";

import { isTabVisible, type TabAccess, type TabKey } from "~/layout/tabs";

const none: TabAccess = {
  machines: false,
  dns: false,
  users: false,
  policy: false,
  settings: false,
  authKeys: false,
};
const admin: TabAccess = {
  machines: true,
  dns: true,
  users: true,
  policy: true,
  settings: true,
  authKeys: true,
};
const viewer: TabAccess = { ...none, machines: true, users: true, authKeys: true };
const keys: TabKey[] = ["machines", "users", "policy", "dns", "settings"];
const visible = (access: TabAccess, config: boolean) =>
  keys.filter((key) => isTabVisible(key, access, config));

describe("navigation tabs", () => {
  test("roles that read settings see DNS and Settings only with Headscale's config", () => {
    expect(visible(admin, true)).toEqual(keys);
    expect(visible(admin, false)).toEqual(["machines", "users", "policy"]);
  });

  test("a viewer gets Settings for their own auth keys, with or without the config", () => {
    expect(visible(viewer, true)).toEqual(["machines", "users", "settings"]);
    expect(visible(viewer, false)).toEqual(["machines", "users", "settings"]);
  });

  test("no auth key rights, no Settings", () => {
    expect(visible({ ...viewer, authKeys: false }, true)).toEqual(["machines", "users"]);
    expect(visible(none, true)).toEqual([]);
  });
});
