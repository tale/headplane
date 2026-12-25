import {
  authContext,
  headscaleContext,
  headscaleLiveStoreContext,
  requestApiContext,
} from "~/server/context";
import { isDataWithApiError } from "~/server/headscale/api/error-client";
import { nodesResource, usersResource } from "~/server/headscale/live-store";
import { grantsFor } from "~/server/web/auth";
import { Capabilities } from "~/server/web/roles";
import { allows } from "~/server/web/scopes";
import log from "~/utils/log";

import type { Route } from "./+types/overview";

// The logic for deciding policy factors is very complicated because
// there are so many factors that need to be accounted for:
// 1. Does the user have permission to read the policy?
// 2. Does the user have permission to write to the policy?
// 3. Is the Headscale policy in file or database mode?
//    If database, we can read/write easily via the API.
//    If in file mode, we can only write if the Headscale config is available.
export async function aclLoader({ request, context }: Route.LoaderArgs) {
  const auth = context.get(authContext);
  const getRequestApi = context.get(requestApiContext);
  const headscaleLiveStore = context.get(headscaleLiveStoreContext);

  const principal = await auth.requireCapability(request, Capabilities.read_policy);

  const flags = {
    // Can the user write to the ACL policy
    access: auth.can(principal, Capabilities.write_policy),
    writable: false,
    canEditGrants: context.get(headscaleContext).capabilities.policySupportsGrants,
    policy: "",
    // Context for the visual editor; both are optional.
    users: [] as string[],
    tagUsage: [] as { tag: string; nodes: string[] }[],
  };

  // Try to load the ACL policy from the API.
  const { api } = await getRequestApi(request, "policy");

  try {
    const grants = grantsFor(principal);
    const [nodesSnap, usersSnap] = await Promise.all([
      auth.can(principal, Capabilities.read_machines) || allows(grants, "devices.read")
        ? headscaleLiveStore.get(nodesResource, api)
        : undefined,
      auth.can(principal, Capabilities.read_users) || allows(grants, "users.read")
        ? headscaleLiveStore.get(usersResource, api)
        : undefined,
    ]);
    if (usersSnap) flags.users = usersSnap.data.map((user) => user.name).sort();
    if (nodesSnap) {
      const usage = new Map<string, string[]>();
      for (const node of nodesSnap.data) {
        for (const tag of node.tags) {
          usage.set(tag, [...(usage.get(tag) ?? []), node.givenName || node.name]);
        }
      }
      flags.tagUsage = Array.from(usage.entries())
        .map(([tag, nodes]) => ({ tag, nodes }))
        .sort((a, b) => a.tag.localeCompare(b.tag));
    }
  } catch (error) {
    log.warn("api", "Failed to load ACL editor context: %s", String(error));
  }

  try {
    const { policy, updatedAt } = await api.policy.get();
    flags.writable = updatedAt !== null;
    flags.policy = policy;
    return flags;
  } catch (error) {
    // Database mode before the first save. Any other failure must not look
    // like an empty policy, or saving one would replace the real policy.
    if (isDataWithApiError(error) && error.data.rawData.includes("acl policy not found")) {
      flags.policy = "";
      flags.writable = true;
      return flags;
    }

    // File mode without a file, which is Headscale's default configuration.
    if (
      isDataWithApiError(error) &&
      String(error.data.data?.message).startsWith('reading policy from path "":')
    ) {
      return flags;
    }

    throw error;
  }
}
