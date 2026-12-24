import type { LoaderFunctionArgs } from "react-router";

import {
  appConfigContext,
  authContext,
  headscaleApiKeyContext,
  headscaleContext,
} from "~/server/context";
import { ActionError } from "~/server/web/actions";
import { grantsFor, isPersonalPrincipal } from "~/server/web/auth";
import { matchesOidcIdentity } from "~/server/web/headscale-identity";
import { allows } from "~/server/web/scopes";
import type { Machine, User } from "~/types";

export async function personalAccess({ request, context }: LoaderFunctionArgs) {
  const auth = context.get(authContext);
  const principal = await auth.require(request).catch(() => {
    throw new ActionError("Your session has ended. Sign in again.", 401);
  });
  if (!isPersonalPrincipal(principal) || principal.kind !== "oidc") {
    throw new ActionError("Personal self-service requires an eligible SSO account.", 403);
  }

  const config = context.get(appConfigContext);
  const issuer = config.oidc?.issuer;
  const apiKey = context.get(headscaleApiKeyContext);
  if (!issuer || !apiKey) {
    throw new ActionError("Personal self-service requires OIDC and a Headscale API key.", 503);
  }

  const api = context.get(headscaleContext).client(apiKey);
  const linkedId = principal.user.headscaleUserId;
  const matches = (candidate: User) =>
    matchesOidcIdentity(candidate, issuer, principal.user.subject);
  let user = linkedId
    ? (await api.users.list({ id: linkedId })).find((u) => u.id === linkedId && matches(u))
    : undefined;
  // A recreated account may have a new ID. Never recover a link by email.
  if (!user) {
    const candidates = (await api.users.list()).filter(matches);
    if (
      candidates.length === 1 &&
      (await auth.linkHeadscaleUser(principal.user.id, candidates[0].id))
    ) {
      user = candidates[0];
    }
  }
  const grants = grantsFor(principal);
  return {
    principal,
    grants,
    permissions: {
      account: allows(grants, "users.read", true),
      directory: allows(grants, "users.read"),
      devices: allows(grants, "devices.read", true),
      allDevices: allows(grants, "devices.read"),
      editDevices: !!(
        grants["devices.rename"] ||
        grants["devices.delete"] ||
        grants["devices.expire"] ||
        grants["devices.tags"] ||
        grants["devices.routes"]
      ),
      keys: allows(grants, "keys.read", true),
      allKeys: allows(grants, "keys.read"),
      createKeys: allows(grants, "keys.create", true),
      createForOthers: allows(grants, "keys.create"),
      policy: allows(grants, "policy.read"),
      dns: allows(grants, "dns.read"),
      roles: allows(grants, "roles.manage"),
    },
    api,
    user,
    server: config.headscale.public_url ?? config.headscale.url,
  };
}

export function ownsPersonalDevice(node: Machine, userId: string): boolean {
  return node.user?.id === userId && node.tags.length === 0;
}
