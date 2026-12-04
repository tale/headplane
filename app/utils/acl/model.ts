// Plain data only, no server or React imports: the evaluator runs in the loader and the browser.
// Mirrors Headscale policy v2; grant `app` capabilities are ignored.

export type NodeId = string;

/** A single node reduced to only what ACL resolution needs. */
export interface AclNode {
  id: NodeId;
  name: string; // givenName || name
  ips: string[]; // ipAddresses, used for CIDR/host-alias matching
  user?: string; // User.name without the trailing "@" (see to-node.ts)
  userAliases?: string[]; // email and provider identifier, which Headscale also matches
  tags: string[]; // e.g. ["tag:web"]; forced tags + advertised, as Headscale reports
  routes: string[]; // approvedRoutes — needed for autogroup:internet / subnet dsts
  hasExitNode: boolean; // approved 0.0.0.0/0 or ::/0
}

/** A parsed port range. `*` becomes { start: 0, end: 65535 }. */
export interface PortRange {
  start: number;
  end: number;
}

export type Protocol = "tcp" | "udp" | "icmp" | "sctp" | string;

/** The policy array a rule lives in; rule indexes count within it. */
export type RuleSection = "acls" | "grants";

export interface DstEntry {
  alias: string; // "tag:web"        (everything before the final ":")
  ports: PortRange[]; // parsed from ":22,80-90" or ":*"
  raw: string;
  proto?: Protocol; // grants carry the protocol per `ip` entry
}

export interface AclRule {
  section: RuleSection;
  index: number; // position in its section; the back-reference an edge carries
  action: "accept"; // Headscale v2 only supports accept in acls[]
  src: string[]; // raw src aliases (unexpanded)
  dst: DstEntry[];
  proto?: Protocol; // undefined = all protocols
}

export interface AclPolicy {
  groups: Record<string, string[]>;
  tagOwners: Record<string, string[]>;
  hosts: Record<string, string>;
  acls: AclRule[];
  /** Network part of `grants`, one dst entry per alias and `ip` spec. */
  grants: AclRule[];
}

// --- Evaluation output -----------------------------------------------------

/** Why a given (src -> dst) edge exists: which rule + what it permits. */
export interface EdgeRule {
  section: RuleSection;
  ruleIndex: number;
  proto?: Protocol;
  ports: PortRange[];
  /** The dst token that matched; a rule can list many destinations unrelated to this pair. */
  dstAlias: string;
}

/** Sentinel dst for `autogroup:internet` — not a peer, the exit-node world. */
export const INTERNET: NodeId = "__internet__";

/**
 * A dst CIDR matching no node is usually a LAN behind a subnet router, so it gets its own node.
 * One per CIDR, unlike INTERNET: collapsing subnets would hide which router serves which.
 */
const SUBNET_PREFIX = "__subnet__:";

export function subnetNodeId(cidr: string): NodeId {
  return `${SUBNET_PREFIX}${cidr}`;
}

export function isSubnetNodeId(id: NodeId): boolean {
  return id.startsWith(SUBNET_PREFIX);
}

export function subnetCidrOf(id: NodeId): string | null {
  return isSubnetNodeId(id) ? id.slice(SUBNET_PREFIX.length) : null;
}

/** An off-mesh subnet reached as a dst, plus who advertises a route to it. */
export interface SubnetInfo {
  id: NodeId;
  cidr: string;
  /** Nodes whose approved routes cover this CIDR. Empty = nothing routes it. */
  routers: NodeId[];
}

export interface AclEdge {
  src: NodeId;
  dst: NodeId; // a real node id, INTERNET, or a subnet pseudo-node
  rules: EdgeRule[]; // one entry per rule/dst-port-spec that allows this pair
}

export interface AclWarning {
  message: string;
  section?: RuleSection;
  ruleIndex?: number;
  /** The offending text as written, so the UI can highlight it instead of the whole rule. */
  token?: string;
}

export interface AclEvaluation {
  edges: AclEdge[];
  /** Skipped rules are absent: look rules up by `.section` and `.index`, not array position. */
  rules: AclRule[];
  /** Off-mesh subnets that appeared as a dst; the map draws these as nodes. */
  subnets: SubnetInfo[];
  reachOut: Map<NodeId, NodeId[]>; // src -> everything it can reach
  reachIn: Map<NodeId, NodeId[]>; // dst -> everything that can reach it
  /** Static aliases only: autogroup:self couples src and dst, so it has no fixed expansion. */
  expansions: Map<string, NodeId[]>;
  warnings: AclWarning[]; // unresolved aliases, wildcard blow-ups, etc.
}
