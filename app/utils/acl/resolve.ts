import {
  type AclNode,
  type AclPolicy,
  type AclWarning,
  INTERNET,
  type NodeId,
  type RuleSection,
  subnetNodeId,
} from "./model";

interface Cidr {
  // IPv4 only; v6 tokens fall back to exact-string match (see matchCidrInto).
  net: number;
  mask: number;
}

interface IndexedNode {
  node: AclNode;
  v4: number[];
  v6: string[]; // raw IPv6 strings, for exact-match fallback
}

export interface EvalContext {
  policy: AclPolicy;
  nodes: AclNode[];
  byId: Map<NodeId, AclNode>;
  byUser: Map<string, NodeId[]>;
  byTag: Map<string, NodeId[]>;
  indexed: IndexedNode[];
  /** Off-mesh subnet pseudo-nodes discovered during expansion: id -> cidr. */
  subnets: Map<NodeId, string>;
  warnings: AclWarning[];
  /** Set by evaluate.ts so a warning can point back at the rule being expanded. */
  section?: RuleSection;
  ruleIndex?: number;
}

function warn(ctx: EvalContext, message: string, token?: string): void {
  ctx.warnings.push({ message, section: ctx.section, ruleIndex: ctx.ruleIndex, token });
}

export function buildContext(policy: AclPolicy, nodes: AclNode[]): EvalContext {
  const byId = new Map<NodeId, AclNode>();
  const byUser = new Map<string, NodeId[]>();
  const byTag = new Map<string, NodeId[]>();
  const indexed: IndexedNode[] = [];

  for (const node of nodes) {
    byId.set(node.id, node);
    if (node.user) push(byUser, normalizeUser(node.user), node.id);
    for (const alias of node.userAliases ?? []) push(byUser, alias, node.id);
    for (const tag of node.tags) push(byTag, tag, node.id);

    const v4: number[] = [];
    const v6: string[] = [];
    for (const ip of node.ips) {
      const n = v4ToInt(ip);
      if (n != null) v4.push(n);
      else v6.push(ip);
    }
    indexed.push({ node, v4, v6 });
  }

  return { policy, nodes, byId, byUser, byTag, indexed, subnets: new Map(), warnings: [] };
}

export interface ExpandOptions {
  side: "src" | "dst";
  counterpart?: AclNode; // required only for autogroup:self
}

export function expandAlias(alias: string, ctx: EvalContext, opts: ExpandOptions): Set<NodeId> {
  const out = new Set<NodeId>();

  if (alias === "*") {
    for (const n of ctx.nodes) out.add(n.id);
    return out;
  }

  if (alias.startsWith("tag:")) {
    for (const id of ctx.byTag.get(alias) ?? []) out.add(id);
    return out;
  }

  if (alias.startsWith("group:")) {
    for (const id of expandGroup(alias, ctx, new Set())) out.add(id);
    return out;
  }

  if (alias.startsWith("autogroup:")) {
    return expandAutogroup(alias, ctx, opts);
  }

  const hostCidr = ctx.policy.hosts[alias];
  if (hostCidr != null) {
    matchCidrOrSubnet(out, hostCidr, ctx, opts, alias);
    return out;
  }

  if (looksLikeIp(alias)) {
    matchCidrOrSubnet(out, alias, ctx, opts, alias);
    return out;
  }

  // Otherwise a bare user identity.
  const ids = ctx.byUser.get(normalizeUser(alias));
  if (ids) for (const id of ids) out.add(id);
  else warn(ctx, `Unresolved alias "${alias}" (no matching user, tag, host, or IP)`, alias);
  return out;
}

function expandAutogroup(alias: string, ctx: EvalContext, opts: ExpandOptions): Set<NodeId> {
  const out = new Set<NodeId>();
  switch (alias) {
    case "autogroup:internet":
      if (opts.side === "dst") out.add(INTERNET);
      else warn(ctx, `autogroup:internet is not valid as a src`, "autogroup:internet");
      return out;
    case "autogroup:member":
      for (const n of ctx.nodes) if (n.user && n.tags.length === 0) out.add(n.id);
      return out;
    case "autogroup:tagged":
      for (const n of ctx.nodes) if (n.tags.length > 0) out.add(n.id);
      return out;
    case "autogroup:self": {
      if (opts.side !== "dst" || !opts.counterpart?.user) {
        warn(ctx, `autogroup:self needs a dst context with a user-owned src`, "autogroup:self");
        return out;
      }
      const owner = normalizeUser(opts.counterpart.user);
      for (const n of ctx.nodes)
        if (n.user && normalizeUser(n.user) === owner && n.tags.length === 0) out.add(n.id);
      return out;
    }
    case "autogroup:danger-all":
      if (opts.side === "src") for (const n of ctx.nodes) out.add(n.id);
      else warn(ctx, `autogroup:danger-all is not valid as a dst`, "autogroup:danger-all");
      return out;
    default:
      warn(ctx, `Unknown autogroup "${alias}"`, alias);
      return out;
  }
}

function expandGroup(group: string, ctx: EvalContext, seen: Set<string>): Set<NodeId> {
  const out = new Set<NodeId>();
  if (seen.has(group)) return out; // cycle guard
  seen.add(group);
  const members = ctx.policy.groups[group];
  if (!members) {
    warn(ctx, `Undefined group "${group}"`, group);
    return out;
  }
  for (const member of members) {
    if (member.startsWith("group:")) for (const id of expandGroup(member, ctx, seen)) out.add(id);
    else if (member.startsWith("tag:")) for (const id of ctx.byTag.get(member) ?? []) out.add(id);
    else for (const id of ctx.byUser.get(normalizeUser(member)) ?? []) out.add(id);
  }
  return out;
}

// --- IP / CIDR helpers (IPv4) ----------------------------------------------
// shortcut: IPv6 prefixes only match exact addresses; add v6 prefix math if policies use them.

/**
 * An unmatched range is off-mesh: as a dst it becomes a subnet node; as a src
 * it is only reported, since a subnet has no node for an edge to start from.
 */
function matchCidrOrSubnet(
  out: Set<NodeId>,
  cidr: string,
  ctx: EvalContext,
  opts: ExpandOptions,
  label: string,
): void {
  if (matchCidrInto(out, cidr, ctx)) return;

  if (opts.side === "dst") {
    const id = subnetNodeId(cidr);
    ctx.subnets.set(id, cidr);
    out.add(id);
    return;
  }

  warn(
    ctx,
    `"${label}" matches no node; an off-mesh range as src cannot be drawn (only dst ranges become subnets)`,
    label,
  );
}

/** Returns true if the token matched at least one node. */
function matchCidrInto(out: Set<NodeId>, token: string, ctx: EvalContext): boolean {
  let matched = false;
  const cidr = parseCidr(token);
  if (!cidr) {
    // Not v4: exact string match (covers v6 tokens).
    for (const ix of ctx.indexed)
      if (ix.v6.includes(token)) {
        out.add(ix.node.id);
        matched = true;
      }
    return matched;
  }
  for (const ix of ctx.indexed)
    for (const ip of ix.v4)
      if ((ip & cidr.mask) === (cidr.net & cidr.mask)) {
        out.add(ix.node.id);
        matched = true;
        break;
      }
  return matched;
}

/** True if `outer` contains `inner`. Masks are contiguous, so a smaller mask is a broader prefix. */
export function cidrCovers(outer: string, inner: string): boolean {
  if (outer === inner) return true;
  const o = parseCidr(outer);
  const i = parseCidr(inner);
  if (!o || !i) return false;
  if (o.mask > i.mask) return false; // outer is narrower than inner
  return (i.net & o.mask) === (o.net & o.mask);
}

function parseCidr(token: string): Cidr | null {
  const [addr, bitsRaw] = token.split("/");
  const net = v4ToInt(addr);
  if (net == null) return null;
  const bits = bitsRaw === undefined ? 32 : Number(bitsRaw);
  if (!Number.isInteger(bits) || bits < 0 || bits > 32) return null;
  const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
  return { net, mask };
}

function v4ToInt(ip: string): number | null {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  let n = 0;
  for (const p of parts) {
    const x = Number(p);
    if (!Number.isInteger(x) || x < 0 || x > 255 || (p.length > 1 && p[0] === "0")) return null;
    n = (n << 8) | x;
  }
  return n >>> 0;
}

function looksLikeIp(token: string): boolean {
  // Headscale reads any token with "@" as a user, such as a provider URL plus "@".
  if (token.includes("@")) return false;
  return token.includes("/") || token.includes(":") || /^\d+\.\d+\.\d+\.\d+$/.test(token);
}

function normalizeUser(u: string): string {
  return u.endsWith("@") ? u.slice(0, -1) : u;
}

function push(map: Map<string, NodeId[]>, key: string, id: NodeId): void {
  const arr = map.get(key);
  if (arr) arr.push(id);
  else map.set(key, [id]);
}

export { INTERNET };
