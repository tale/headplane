// Policy text -> the evaluator's AclPolicy, on top of the editor's parser.

import { hasPortSpec, parsePolicy as parsePolicyFile } from "~/utils/acl-policy";

import type { AclPolicy, AclRule, AclWarning, DstEntry, PortRange, Protocol } from "./model";

export interface ParseResult {
  policy: AclPolicy;
  warnings: AclWarning[];
}

const FULL_RANGE: PortRange = { start: 0, end: 65535 };
// Headscale takes one port or range per grant `ip` entry.
const GRANT_PORTS = /^(\*|\d{1,5}(-\d{1,5})?)$/;

export function parsePolicy(policyText: string): ParseResult {
  const parsed = parsePolicyFile(policyText);
  if (!parsed.ok) {
    return {
      policy: { groups: {}, tagOwners: {}, hosts: {}, acls: [], grants: [] },
      warnings: [{ message: `Failed to parse policy: ${parsed.error}` }],
    };
  }

  const { groups, tagOwners, hosts } = parsed.policy;
  const warnings: AclWarning[] = [];
  const acls: AclRule[] = [];
  const grants: AclRule[] = [];

  parsed.policy.acls.forEach((r, index) => {
    if (r.action !== "accept") {
      warnings.push({
        message: `acls[${index}] action "${r.action}" is not "accept"; skipped`,
        section: "acls",
        ruleIndex: index,
      });
      return;
    }
    acls.push({
      section: "acls",
      index,
      action: "accept",
      src: r.src,
      dst: r.dst.flatMap((d) => parseDst(d, warnings, index) ?? []),
      proto: r.proto,
    });
  });

  parsed.policy.grants.forEach((grant, index) => {
    const specs: { proto?: Protocol; ports: PortRange[] }[] = [];
    for (const spec of grant.ip) {
      const parsedSpec = parseGrantIp(spec);
      if (parsedSpec) {
        specs.push(parsedSpec);
        continue;
      }
      warnings.push({
        message: `ip "${spec}" in grants[${index}] is not a valid protocol and port; skipped`,
        section: "grants",
        ruleIndex: index,
        token: spec,
      });
    }
    // An `app`-only grant permits no network traffic.
    if (specs.length === 0) return;

    grants.push({
      section: "grants",
      index,
      action: "accept",
      src: grant.src,
      dst: grant.dst.flatMap((alias) => specs.map((spec) => ({ alias, raw: alias, ...spec }))),
    });
  });

  return { policy: { groups, tagOwners, hosts, acls, grants }, warnings };
}

/** `*`, `proto:ports` or bare `ports`; null when Headscale would reject it. */
export function parseGrantIp(spec: string): { proto?: Protocol; ports: PortRange[] } | null {
  if (spec === "*") return { ports: [FULL_RANGE] };

  const parts = spec.split(":");
  if (parts.length > 2) return null;
  const proto = parts.length === 2 ? parts[0] : undefined;
  const ports = parts[parts.length - 1];
  if (proto === "" || !GRANT_PORTS.test(ports)) return null;

  return { proto: proto === "*" ? undefined : proto, ports: parsePorts(ports) };
}

/**
 * Split one dst token into alias + ports, on the last colon (aliases and IPv6
 * carry colons). Null when Headscale would reject it: never widened to all ports.
 */
export function parseDst(
  raw: string,
  warnings?: AclWarning[],
  ruleIndex?: number,
): DstEntry | null {
  if (!hasPortSpec(raw)) {
    warnings?.push({
      message: `dst "${raw}"${ruleIndex != null ? ` in acls[${ruleIndex}]` : ""} has no valid port spec; skipped`,
      section: ruleIndex != null ? "acls" : undefined,
      ruleIndex,
      token: raw,
    });
    return null;
  }
  const idx = raw.lastIndexOf(":");
  return { alias: raw.slice(0, idx), ports: parsePorts(raw.slice(idx + 1)), raw };
}

export function parsePorts(spec: string): PortRange[] {
  if (spec === "*") return [FULL_RANGE];
  return spec.split(",").map((part) => {
    const [a, b] = part.split("-");
    const start = Number(a);
    return { start, end: b !== undefined ? Number(b) : start };
  });
}
