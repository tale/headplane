// Kept apart so the evaluator never imports app types. Headscale matches user
// tokens on the plain name (it appends "@" itself).

import type { PopulatedNode } from "~/utils/node-info";

import type { AclNode } from "./model";

export function toAclNode(node: PopulatedNode): AclNode {
  return {
    id: node.id,
    name: node.givenName || node.name,
    ips: node.ipAddresses,
    user: node.user?.name, // undefined for tag-only nodes (Headscale 0.28+)
    userAliases: [node.user?.email, node.user?.providerId].filter(
      (alias): alias is string => !!alias,
    ),
    tags: node.tags,
    routes: node.customRouting.subnetApprovedRoutes,
    hasExitNode: node.customRouting.exitApproved,
  };
}
