export const resources = {
  "users.read": "View accounts",
  "devices.read": "View devices",
  "devices.rename": "Rename devices",
  "devices.expire": "Expire devices",
  "devices.delete": "Remove devices",
  "keys.read": "View pre-auth keys",
  "keys.create": "Create pre-auth keys",
  "keys.expire": "Expire pre-auth keys",
} as const;

export const globalActions = {
  "devices.tags": "Manage device tags",
  "devices.routes": "Approve routes and exit nodes",
  "policy.read": "View access policy",
  "policy.write": "Edit access policy",
  "dns.read": "View DNS",
  "dns.write": "Edit DNS",
  "roles.manage": "Manage custom role definitions",
} as const;

export type Permission = keyof typeof resources | keyof typeof globalActions;
export type Scope = "none" | "own" | "all";
export type Grants = Partial<Record<Permission, Exclude<Scope, "none">>>;
export const permissions = Object.keys({ ...resources, ...globalActions }) as Permission[];

export const personalGrants: Grants = {
  "users.read": "own",
  "devices.read": "own",
  "devices.rename": "own",
  "devices.expire": "own",
  "devices.delete": "own",
  "keys.read": "own",
  "keys.create": "own",
  "keys.expire": "own",
};

export function allows(grants: Grants, permission: Permission, owned = false) {
  return (
    grants[permission] === "all" ||
    (owned && grants[permission] === "own" && Object.hasOwn(resources, permission))
  );
}

export function covers(limit: Grants, requested: Grants) {
  return permissions.every(
    (key) => !requested[key] || allows(limit, key, requested[key] === "own"),
  );
}

const dependencies: Partial<Record<Permission, Permission>> = {
  "devices.rename": "devices.read",
  "devices.expire": "devices.read",
  "devices.delete": "devices.read",
  "devices.tags": "devices.read",
  "devices.routes": "devices.read",
  "keys.expire": "keys.read",
  "keys.create": "users.read",
  "policy.write": "policy.read",
  "dns.write": "dns.read",
};

// Creating a key for oneself requires no directory or key-list access.
function prerequisite(key: Permission, scope: Scope) {
  return key === "keys.create" && scope !== "all" ? undefined : dependencies[key];
}

export function changeScope(current: Grants, key: Permission, scope: Scope): Grants {
  const next = { ...current };
  if (scope === "none") delete next[key];
  else {
    next[key] = scope;
    const read = prerequisite(key, scope);
    if (read && !allows(next, read, scope === "own")) next[read] = scope;
  }
  for (const action of permissions) {
    const level = next[action];
    if (level && prerequisite(action, level) === key && !allows(next, key, level === "own")) {
      if (scope === "own" && Object.hasOwn(resources, action)) next[action] = "own";
      else delete next[action];
    }
  }
  return next;
}

export function parseGrants(values: string[]): Grants | undefined {
  const grants: Grants = {};
  for (const token of values) {
    const [name, scope, ...extra] = token.split(":");
    const key = permissions.find((p) => p === name);
    if (!key || extra.length || grants[key] || (scope !== "all" && scope !== "own")) return;
    if (scope === "own" && !Object.hasOwn(resources, key)) return;
    grants[key] = scope;
  }
  if (!values.length) return;
  for (const key of permissions) {
    const scope = grants[key];
    if (!scope) continue;
    const read = prerequisite(key, scope);
    if (read && !allows(grants, read, scope === "own")) return;
  }
  return grants;
}
