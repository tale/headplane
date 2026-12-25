import type { User } from "~/types/User";

import { isUserPrincipal, type Principal } from "./auth";

/**
 * Extracts the OIDC subject from a Headscale user's providerId.
 * Headscale stores providerId as a URL where the last path segment
 * is the subject (e.g. "https://idp.example.com/<uuid>"). This is
 * the ONLY place this parsing should occur, all other code should
 * use the stable headscale_user_id link on the Headplane user record.
 */
function getOidcSubject(user: User): string | undefined {
  if (user.provider !== "oidc" || !user.providerId) {
    return;
  }

  const segment = user.providerId.split("/").pop();
  return segment ? decodeURIComponent(segment) : segment;
}

/**
 * Finds the Headscale user matching the given OIDC identity.
 * Tries subject match first (providerId last segment), then falls
 * back to email match. The fallback is needed because some IDPs
 * issue different subjects per client application.
 */
export function findHeadscaleUserBySubject(
  users: User[],
  subject: string,
  email?: string,
): User | undefined {
  const bySubject = users.find((u) => getOidcSubject(u) === subject);
  if (bySubject) {
    return bySubject;
  }

  if (!email) {
    return;
  }

  return users.find((u) => u.email === email);
}

/**
 * Checks if the given principal owns the given Headscale user. It checks
 *  first with the stable linked headscale_user_id then OIDC.
 */
export function ownsHeadscaleUser(principal: Principal, user: User): boolean {
  if (!isUserPrincipal(principal)) {
    return false;
  }

  return (
    principal.user.headscaleUserId === user.id || getOidcSubject(user) === principal.user.subject
  );
}

export function matchesOidcIdentity(user: User, issuer: string, subject: string): boolean {
  const providerId = user.providerId;
  if (
    !providerId ||
    providerId.slice(0, providerId.lastIndexOf("/")) !== issuer.replace(/\/+$/, "")
  ) {
    return false;
  }

  try {
    return getOidcSubject(user) === subject;
  } catch {
    return false;
  }
}
