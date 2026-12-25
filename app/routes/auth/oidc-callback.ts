import { data, redirect } from "react-router";

import {
  appConfigContext,
  authContext,
  headscaleApiKeyContext,
  headscaleConfigContext,
  headscaleContext,
  oidcContext,
} from "~/server/context";
import { headscaleErrorMessage } from "~/server/headscale/api/error-client";
import { logOidcError } from "~/server/oidc/provider";
import { hasRestrictions, signInRefusal } from "~/server/oidc/restrictions";
import { isPersonalRole } from "~/server/web/auth";
import { findHeadscaleUserBySubject } from "~/server/web/headscale-identity";
import { isBuiltInRole } from "~/server/web/roles";
import log from "~/utils/log";
import { createOidcStateCookie } from "~/utils/oidc-state";

import type { Route } from "./+types/oidc-callback";

export async function loader({ request, context, url }: Route.LoaderArgs) {
  const auth = context.get(authContext);
  const config = context.get(appConfigContext);
  const headscale = context.get(headscaleContext);
  const headscaleApiKey = context.get(headscaleApiKeyContext);
  const oidc = context.get(oidcContext);

  if (oidc.state !== "enabled") {
    throw data(`OIDC is unavailable: ${oidc.reason}`, { status: 501 });
  }
  const service = oidc.value;

  if (url.searchParams.toString().length === 0) {
    log.warn("auth", "Called OIDC callback without query parameters");
    return redirect("/login?s=error_no_query");
  }

  const cookie = createOidcStateCookie(config);
  const oidcCookieState = await cookie.parse(request.headers.get("Cookie"));

  if (oidcCookieState == null) {
    log.warn("auth", "Called OIDC callback without session cookie");
    return redirect("/login?s=error_no_session");
  }

  // The state cookie is single-use, so drop it whether the callback succeeds or not.
  const clearState = await cookie.clear();
  const { state, nonce, redirect_uri, verifier } = oidcCookieState;
  if (!state || !nonce || !redirect_uri || !verifier) {
    log.warn("auth", "OIDC session cookie is missing required fields");
    return redirect("/login?s=error_invalid_session", { headers: { "Set-Cookie": clearState } });
  }

  const flowState = {
    state,
    nonce,
    codeVerifier: verifier,
    redirectUri: redirect_uri,
  };

  // Without Headscale's config there are no restrictions to read.
  const oidcConfig = context.get(headscaleConfigContext).getOIDCConfig();
  const restrictions = oidcConfig && {
    ...oidcConfig,
    requireVerifiedEmail:
      headscale.capabilities.signInCanRequireVerifiedEmail && oidcConfig.emailVerifiedRequired,
  };
  const isRestricted = restrictions !== undefined && hasRestrictions(restrictions);

  const result = await service.handleCallback(url.searchParams, flowState, {
    readUserInfo: isRestricted,
  });
  if (!result.ok) {
    logOidcError("OIDC callback failed", result.error);
    return redirect("/login?s=error_auth_failed", { headers: { "Set-Cookie": clearState } });
  }

  const identity = result.value;
  const refusal = isRestricted ? signInRefusal(restrictions, identity) : undefined;
  if (refusal) {
    // Owners get through so a restriction can't lock them out of fixing it.
    if ((await auth.roleForSubject(identity.subject)) !== "owner") {
      log.warn(
        "auth",
        "Refused SSO sign-in for %s: %s",
        identity.email ?? identity.subject,
        refusal,
      );
      return redirect("/login?s=error_not_allowed", { headers: { "Set-Cookie": clearState } });
    }

    log.warn("auth", "Letting owner %s sign in despite: %s", identity.subject, refusal);
  }

  const claimedRole =
    identity.role && identity.role !== "owner" && isBuiltInRole(identity.role)
      ? identity.role
      : undefined;

  const userId = await auth.findOrCreateUser(
    identity.subject,
    {
      name: identity.name,
      email: identity.email,
      picture: identity.picture,
    },
    {
      initialRole: claimedRole ?? config.oidc?.default_role,
      syncRole: claimedRole,
    },
  );

  let isLinked = false;
  const personal = isPersonalRole((await auth.roleForSubject(identity.subject)) ?? "member");
  if (!personal) {
    try {
      const hsApi = headscale.client(headscaleApiKey!);
      const [hsUsers, claimed] = await Promise.all([
        hsApi.users.list(),
        auth.claimedHeadscaleUserIds(),
      ]);

      const unclaimed = hsUsers.filter((u) => !claimed.has(u.id));
      const hsUser = findHeadscaleUserBySubject(unclaimed, identity.subject, identity.email);
      if (hsUser) {
        isLinked = await auth.linkHeadscaleUser(userId, hsUser.id);
      }
    } catch (error) {
      log.warn(
        "auth",
        "Failed to link Headscale user: %s",
        headscaleErrorMessage(error) ?? String(error),
      );
    }
  }

  // Only persist the id_token when RP-initiated logout is enabled — otherwise
  // we'd be storing a credential we never use.
  const idToken = config.oidc?.use_end_session ? identity.idToken : undefined;
  const headers = new Headers();
  headers.append("Set-Cookie", clearState);
  headers.append(
    "Set-Cookie",
    await auth.createOidcSession(
      userId,
      {
        name: identity.name,
        email: identity.email,
        username: identity.username,
      },
      { idToken },
    ),
  );

  return redirect(personal ? "/personal" : isLinked ? "/" : "/link", { headers });
}
