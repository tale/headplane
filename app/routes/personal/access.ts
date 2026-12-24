import type { LoaderFunctionArgs } from "react-router";

import {
  appConfigContext,
  authContext,
  headscaleApiKeyContext,
  headscaleContext,
} from "~/server/context";
import { ActionError } from "~/server/web/actions";
import { isPersonalPrincipal } from "~/server/web/auth";
import { matchesOidcIdentity } from "~/server/web/headscale-identity";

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
  const users = await api.users.list(linkedId ? { id: linkedId } : undefined);
  const user = users.find(
    (user) =>
      (!linkedId || user.id === linkedId) &&
      matchesOidcIdentity(user, issuer, principal.user.subject),
  );

  // Require an issuer and subject match even for a previously linked account.
  // Older versions also linked by email or let users pick an account.
  const ownsUser = user && (linkedId || (await auth.linkHeadscaleUser(principal.user.id, user.id)));
  return {
    principal,
    api,
    user: ownsUser ? user : undefined,
    server: config.headscale.public_url ?? config.headscale.url,
  };
}
