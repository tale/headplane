// Who a device belongs to, and the user-level view of an evaluation.

import { adjacency } from "./evaluate";
import type { AclEdge, AclEvaluation, AclNode, NodeId } from "./model";

/** Tagged devices belong to their tags, not to the user who registered them. */
export function ownerOf(node: AclNode): string | null {
  if (node.tags.length > 0) return [...node.tags].sort().join(", ");
  return node.user ?? null;
}

/** Users by name, then tag sets, then unowned; so one owner's devices sit together. */
export function sortByOwner(nodes: AclNode[]): AclNode[] {
  const rank = (node: AclNode) => {
    const owner = ownerOf(node);
    if (owner === null) return "2";
    return node.tags.length > 0 ? `1${owner}` : `0${owner}`;
  };
  return [...nodes].sort((a, b) => rank(a).localeCompare(rank(b)) || a.name.localeCompare(b.name));
}

const USER_PREFIX = "__user__:";

export function userNodeId(user: string): NodeId {
  return `${USER_PREFIX}${user}`;
}

export function isUserNodeId(id: NodeId): boolean {
  return id.startsWith(USER_PREFIX);
}

export interface UserView {
  /** One node per user, plus every tagged or unowned device as itself. */
  nodes: AclNode[];
  evaluation: AclEvaluation;
  /** User node id -> the devices folded into it. */
  members: Map<NodeId, NodeId[]>;
  /** Aggregated edge id (`src->dst`) -> underlying device-pair flow count. */
  flowCounts: Map<string, number>;
}

/**
 * Folds each user's untagged devices into one node, so edges read user -> user
 * and user -> device. Flows between one user's own devices have no line here.
 * `users` adds users without devices, so they show up as isolated.
 */
export function aggregateByUser(
  evaluation: AclEvaluation,
  nodes: AclNode[],
  users: string[],
): UserView {
  const byUser = new Map<NodeId, AclNode>();
  const members = new Map<NodeId, NodeId[]>();
  const devices: AclNode[] = [];
  const groupOf = new Map<NodeId, NodeId>();

  const userNode = (name: string) => {
    const id = userNodeId(name);
    if (!byUser.has(id)) {
      byUser.set(id, { id, name, user: name, ips: [], tags: [], routes: [], hasExitNode: false });
      members.set(id, []);
    }
    return byUser.get(id)!;
  };

  for (const name of users) userNode(name);
  for (const node of nodes) {
    if (node.tags.length > 0 || !node.user) {
      devices.push(node);
      continue;
    }
    const user = userNode(node.user);
    user.ips.push(...node.ips);
    members.get(user.id)!.push(node.id);
    groupOf.set(node.id, user.id);
  }

  const lift = (id: NodeId) => groupOf.get(id) ?? id;
  const merged = new Map<string, { edge: AclEdge; seen: Set<string>; count: number }>();
  for (const edge of evaluation.edges) {
    const src = lift(edge.src);
    const dst = lift(edge.dst);
    if (src === dst) continue;

    const key = `${src}->${dst}`;
    const entry = merged.get(key) ?? {
      edge: { src, dst, rules: [] },
      seen: new Set<string>(),
      count: 0,
    };
    entry.count += 1;
    merged.set(key, entry);
    for (const rule of edge.rules) {
      const ruleKey = JSON.stringify(rule);
      if (entry.seen.has(ruleKey)) continue;
      entry.seen.add(ruleKey);
      entry.edge.rules.push(rule);
    }
  }

  const edges = [...merged.values()].map(({ edge }) => edge);
  const flowCounts = new Map([...merged.entries()].map(([key, { count }]) => [key, count]));
  const liftAll = (ids: NodeId[]) => [...new Set(ids.map(lift))];

  return {
    nodes: [
      ...[...byUser.values()].sort((a, b) => a.name.localeCompare(b.name)),
      ...sortByOwner(devices),
    ],
    members,
    flowCounts,
    evaluation: {
      ...evaluation,
      edges,
      subnets: evaluation.subnets.map((subnet) => ({
        ...subnet,
        routers: liftAll(subnet.routers),
      })),
      reachOut: adjacency(edges, (e) => [e.src, e.dst]),
      reachIn: adjacency(edges, (e) => [e.dst, e.src]),
      expansions: new Map([...evaluation.expansions].map(([alias, ids]) => [alias, liftAll(ids)])),
    },
  };
}
