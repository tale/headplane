// Policy text -> the evaluator's AclPolicy, on top of the editor's parser.

import { hasPortSpec, parsePolicy as parsePolicyFile } from "~/utils/acl-policy";

import type { AclPolicy, AclRule, AclWarning, DstEntry, PortRange } from "./model";

export interface ParseResult {
  policy: AclPolicy;
  warnings: AclWarning[];
}

const FULL_RANGE: PortRange = { start: 0, end: 65535 };

export function parsePolicy(policyText: string): ParseResult {
  const parsed = parsePolicyFile(policyText);
  if (!parsed.ok) {
    return {
      policy: { groups: {}, tagOwners: {}, hosts: {}, acls: [] },
      warnings: [{ message: `Failed to parse policy: ${parsed.error}` }],
    };
  }

  const { groups, tagOwners, hosts } = parsed.policy;
  const warnings: AclWarning[] = [];
  const acls: AclRule[] = [];

  parsed.policy.acls.forEach((r, index) => {
    if (r.action !== "accept") {
      warnings.push({
        message: `acls[${index}] action "${r.action}" is not "accept"; skipped`,
        ruleIndex: index,
      });
      return;
    }
    acls.push({
      index,
      action: "accept",
      src: r.src,
      dst: r.dst.map((d) => parseDst(d, warnings, index)),
      proto: r.proto,
    });
  });

  return { policy: { groups, tagOwners, hosts, acls }, warnings };
}

/** Split one dst token into alias + ports, on the last colon (aliases and IPv6 carry colons). */
export function parseDst(raw: string, warnings?: AclWarning[], ruleIndex?: number): DstEntry {
  if (!hasPortSpec(raw)) {
    warnings?.push({
      message: `dst "${raw}"${ruleIndex != null ? ` in acls[${ruleIndex}]` : ""} has no valid port spec; defaulting to *`,
      ruleIndex,
      token: raw,
    });
    return { alias: raw, ports: [FULL_RANGE], raw };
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
