import {
  type AclEdge,
  type AclEvaluation,
  type AclNode,
  type AclWarning,
  type EdgeRule,
  INTERNET,
  type NodeId,
  type SubnetInfo,
} from "./model";
import { parsePolicy } from "./parse";
import { buildContext, cidrCovers, type EvalContext, expandAlias } from "./resolve";

// A wildcard rule is quadratic in nodes; past this the browser cannot draw the map.
const MAX_EDGES = 20_000;

export function evaluatePolicy(policyText: string, nodes: AclNode[]): AclEvaluation {
  const { policy, warnings } = parsePolicy(policyText);
  const ctx = buildContext(policy, nodes);
  ctx.warnings.push(...warnings);

  const edgeMap = new Map<string, AclEdge>();
  let truncated = false;

  for (const rule of [...policy.acls, ...policy.grants]) {
    // Warnings raised during expansion are attributed to the current rule.
    ctx.section = rule.section;
    ctx.ruleIndex = rule.index;
    // src cannot contain autogroup:self/internet — expanded once.
    const srcIds = new Set<NodeId>();
    for (const alias of rule.src)
      for (const id of expandAlias(alias, ctx, { side: "src" })) srcIds.add(id);

    for (const srcId of srcIds) {
      const srcNode = ctx.byId.get(srcId)!;
      // dst expanded PER src, because autogroup:self couples the two.
      for (const dst of rule.dst) {
        const dstIds = expandAlias(dst.alias, ctx, { side: "dst", counterpart: srcNode });
        for (const dstId of dstIds) {
          if (dstId === srcId) continue; // no self-loops (INTERNET never equals a src)
          if (edgeMap.size >= MAX_EDGES && !edgeMap.has(`${srcId} ${dstId}`)) {
            truncated = true;
            continue;
          }
          addEdge(edgeMap, srcId, dstId, {
            section: rule.section,
            ruleIndex: rule.index,
            proto: dst.proto ?? rule.proto,
            ports: dst.ports,
            dstAlias: dst.alias,
          });
        }
      }
    }
  }

  if (truncated) {
    ctx.section = undefined;
    ctx.ruleIndex = undefined;
    ctx.warnings.push({
      message: `This policy produces more than ${MAX_EDGES.toLocaleString()} flows; the map shows the first ${MAX_EDGES.toLocaleString()} only. Narrow a wildcard rule to see the rest.`,
    });
  }

  const edges = [...edgeMap.values()];
  // staticExpansions can discover further subnets, so collect them after it.
  const expansions = staticExpansions(ctx);
  return {
    edges,
    rules: [...policy.acls, ...policy.grants],
    subnets: subnetInfos(ctx),
    reachOut: adjacency(edges, (e) => [e.src, e.dst]),
    reachIn: adjacency(edges, (e) => [e.dst, e.src]),
    expansions,
    warnings: dedupeWarnings(ctx.warnings),
  };
}

/** The same alias is re-expanded once per src, so warnings repeat verbatim. */
function dedupeWarnings(warnings: AclWarning[]): AclWarning[] {
  const seen = new Map<string, AclWarning>();
  for (const warning of warnings) {
    const key = `${warning.section ?? "-"}:${warning.ruleIndex ?? "-"}:${warning.message}`;
    if (!seen.has(key)) seen.set(key, warning);
  }
  return [...seen.values()];
}

function subnetInfos(ctx: EvalContext): SubnetInfo[] {
  return [...ctx.subnets].map(([id, cidr]) => ({
    id,
    cidr,
    routers: ctx.nodes.filter((n) => n.routes.some((r) => cidrCovers(r, cidr))).map((n) => n.id),
  }));
}

function addEdge(map: Map<string, AclEdge>, src: NodeId, dst: NodeId, rule: EdgeRule): void {
  const key = `${src} ${dst}`;
  const existing = map.get(key);
  if (existing) existing.rules.push(rule);
  else map.set(key, { src, dst, rules: [rule] });
}

export function adjacency(
  edges: AclEdge[],
  pick: (e: AclEdge) => [NodeId, NodeId],
): Map<NodeId, NodeId[]> {
  const map = new Map<NodeId, Set<NodeId>>();
  for (const e of edges) {
    const [from, to] = pick(e);
    const set = map.get(from) ?? new Set<NodeId>();
    set.add(to);
    map.set(from, set);
  }
  return new Map([...map].map(([k, v]) => [k, [...v]]));
}

// autogroup:self is omitted: it needs a counterpart, so it has no static expansion.
function staticExpansions(ctx: EvalContext): Map<string, NodeId[]> {
  const out = new Map<string, NodeId[]>();
  // A src-only CIDR expanded as a dst would mint a subnet node no rule points at.
  const record = (alias: string, side: "src" | "dst") => {
    if (out.has(alias)) return;
    out.set(alias, [...expandAlias(alias, ctx, { side })]);
  };
  for (const rule of [...ctx.policy.acls, ...ctx.policy.grants]) {
    ctx.section = rule.section;
    ctx.ruleIndex = rule.index;
    for (const a of rule.src) if (!isRelational(a)) record(a, "src");
    for (const d of rule.dst) if (!isRelational(d.alias)) record(d.alias, "dst");
  }
  ctx.section = undefined;
  ctx.ruleIndex = undefined;
  return out;
}

function isRelational(alias: string): boolean {
  return alias === "autogroup:self";
}

export { INTERNET };
