export interface TabAccess {
  machines: boolean;
  dns: boolean;
  users: boolean;
  policy: boolean;
  settings: boolean;
  authKeys: boolean;
}

export type TabKey = "machines" | "users" | "policy" | "dns" | "settings";

// Which navigation tabs to show. DNS and Settings need Headscale's config for
// roles that read settings (read_feature). People who can only make their own
// auth keys (viewers) still get Settings, where Auth keys is their one page.
export function isTabVisible(key: TabKey, access: TabAccess, configAvailable: boolean): boolean {
  if (key === "settings") {
    return access.settings ? configAvailable : access.authKeys;
  }

  return access[key] && (key !== "dns" || configAvailable);
}
