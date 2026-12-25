import { type Grants, personalGrants } from "./scopes";

export type Capabilities = (typeof Capabilities)[keyof typeof Capabilities];
export const Capabilities = {
  ui_access: 1 << 0,
  read_policy: 1 << 1,
  write_policy: 1 << 2,
  read_network: 1 << 3,
  write_network: 1 << 4,
  read_feature: 1 << 5,
  write_feature: 1 << 6,
  configure_iam: 1 << 7,
  read_machines: 1 << 8,
  write_machines: 1 << 9,
  read_users: 1 << 10,
  write_users: 1 << 11,
  generate_authkeys: 1 << 12,
  generate_own_authkeys: 1 << 16,
  use_tags: 1 << 13,
  write_tailnet: 1 << 14,
  owner: 1 << 15,
  personal_access: 1 << 17,
  manage_roles: 1 << 18,
} as const;

export const Roles = {
  owner:
    Capabilities.ui_access |
    Capabilities.read_policy |
    Capabilities.write_policy |
    Capabilities.read_network |
    Capabilities.write_network |
    Capabilities.read_feature |
    Capabilities.write_feature |
    Capabilities.configure_iam |
    Capabilities.read_machines |
    Capabilities.write_machines |
    Capabilities.read_users |
    Capabilities.write_users |
    Capabilities.manage_roles |
    Capabilities.generate_authkeys |
    Capabilities.use_tags |
    Capabilities.write_tailnet |
    Capabilities.owner,

  admin:
    Capabilities.ui_access |
    Capabilities.read_policy |
    Capabilities.write_policy |
    Capabilities.read_network |
    Capabilities.write_network |
    Capabilities.read_feature |
    Capabilities.write_feature |
    Capabilities.configure_iam |
    Capabilities.read_machines |
    Capabilities.write_machines |
    Capabilities.read_users |
    Capabilities.write_users |
    Capabilities.manage_roles |
    Capabilities.generate_authkeys |
    Capabilities.use_tags |
    Capabilities.write_tailnet,

  network_admin:
    Capabilities.ui_access |
    Capabilities.read_policy |
    Capabilities.write_policy |
    Capabilities.read_network |
    Capabilities.write_network |
    Capabilities.read_feature |
    Capabilities.read_machines |
    Capabilities.read_users |
    Capabilities.generate_authkeys |
    Capabilities.use_tags |
    Capabilities.write_tailnet,

  it_admin:
    Capabilities.ui_access |
    Capabilities.read_policy |
    Capabilities.read_network |
    Capabilities.read_feature |
    Capabilities.write_feature |
    Capabilities.configure_iam |
    Capabilities.read_machines |
    Capabilities.write_machines |
    Capabilities.read_users |
    Capabilities.write_users |
    Capabilities.manage_roles |
    Capabilities.generate_authkeys,

  auditor:
    Capabilities.ui_access |
    Capabilities.read_policy |
    Capabilities.read_network |
    Capabilities.read_feature |
    Capabilities.read_machines |
    Capabilities.read_users |
    Capabilities.generate_own_authkeys,

  viewer:
    Capabilities.ui_access |
    Capabilities.read_machines |
    Capabilities.read_users |
    Capabilities.generate_own_authkeys,

  personal: Capabilities.personal_access,

  // No access — user exists but has not been granted any role
  member: 0,
} as const;

export type Role = keyof typeof Roles;
export type CustomRoleId = `custom:${string}`;
export type RoleId = Role | CustomRoleId;

export function isCustomRoleId(role: string): role is CustomRoleId {
  return role.startsWith("custom:");
}

export function isBuiltInRole(role: string): role is Role {
  return Object.hasOwn(Roles, role);
}

export type Capability = keyof typeof Capabilities;

export function hasCapability(role: Role, capability: Capability): boolean {
  return (Roles[role] & Capabilities[capability]) !== 0;
}

export function getRoleFromCapabilities(capabilities: Capabilities): Role {
  const iterable = Roles as Record<string, Capabilities>;
  for (const role in iterable) {
    if (iterable[role] === capabilities) {
      return role as Role;
    }
  }

  return "member";
}

export function capsForRole(role: Role): number {
  return Roles[role];
}

// Only project operations available on the scoped pages. Copying a template
// never grants dashboard access, ownership or account administration.
export function roleTemplate(role: Role): Grants {
  if (role === "member") return {};
  if (role === "personal") return personalGrants;
  const grants: Grants = { ...personalGrants, "devices.read": "all", "users.read": "all" };
  if (hasCapability(role, "write_machines")) {
    grants["devices.rename"] = grants["devices.expire"] = grants["devices.delete"] = "all";
    grants["devices.routes"] = grants["devices.tags"] = "all";
  }
  if (hasCapability(role, "generate_authkeys"))
    grants["keys.read"] = grants["keys.create"] = grants["keys.expire"] = "all";
  if (hasCapability(role, "read_policy")) grants["policy.read"] = "all";
  if (hasCapability(role, "write_policy")) grants["policy.write"] = "all";
  if (hasCapability(role, "read_network")) grants["dns.read"] = "all";
  if (hasCapability(role, "write_network")) grants["dns.write"] = "all";
  if (hasCapability(role, "manage_roles")) grants["roles.manage"] = "all";
  return grants;
}

export function mapRoleToName(role: RoleId) {
  switch (role) {
    case "owner":
      return "Owner";
    case "admin":
      return "Admin";
    case "network_admin":
      return "Network Admin";
    case "it_admin":
      return "IT Admin";
    case "auditor":
      return "Auditor";
    case "viewer":
      return "Viewer";
    case "personal":
      return "Personal self-service";
    case "member":
      return "Member";
    default:
      return "Unknown";
  }
}
