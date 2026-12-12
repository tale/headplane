// Headscale's oidc.allowed_* options, applied to Headplane's own sign-in the
// way doOIDCAuthorization in Headscale's hscontrol/oidc.go applies them.

export interface SignInRestrictions {
  allowedDomains: string[];
  allowedGroups: string[];
  allowedUsers: string[];
  // Headscale 0.28+ with oidc.email_verified_required.
  requireVerifiedEmail: boolean;
}

export interface RestrictionClaims {
  email?: string;
  emailVerified: boolean;
  groups: string[];
}

export function hasRestrictions(restrictions: SignInRestrictions): boolean {
  return (
    restrictions.allowedDomains.length > 0 ||
    restrictions.allowedGroups.length > 0 ||
    restrictions.allowedUsers.length > 0
  );
}

// Returns why sign-in is refused, or undefined when it's allowed.
export function signInRefusal(
  restrictions: SignInRestrictions,
  claims: RestrictionClaims,
): string | undefined {
  const { allowedDomains, allowedGroups, allowedUsers } = restrictions;
  if (allowedGroups.length > 0 && !claims.groups.some((group) => allowedGroups.includes(group))) {
    return "not in any of oidc.allowed_groups";
  }

  const hasEmailChecks = allowedDomains.length > 0 || allowedUsers.length > 0;
  if (hasEmailChecks && restrictions.requireVerifiedEmail && !claims.emailVerified) {
    return "email isn't verified and oidc.email_verified_required is on";
  }

  const email = claims.email ?? "";
  const at = email.lastIndexOf("@");
  if (allowedDomains.length > 0 && (at < 0 || !allowedDomains.includes(email.slice(at + 1)))) {
    return "email domain isn't in oidc.allowed_domains";
  }

  if (allowedUsers.length > 0 && !allowedUsers.includes(email)) {
    return "email isn't in oidc.allowed_users";
  }
}

// Some providers send a single group as a plain string.
export function parseGroupsClaim(value: unknown): string[] | undefined {
  if (typeof value === "string") {
    return [value];
  }

  if (!Array.isArray(value)) {
    return;
  }

  return value.filter((group): group is string => typeof group === "string");
}

// Some providers send the flag as a string. Accepts what Go's ParseBool does.
export function parseEmailVerifiedClaim(value: unknown): boolean {
  if (typeof value === "boolean") {
    return value;
  }

  return typeof value === "string" && ["1", "t", "T", "true", "TRUE", "True"].includes(value);
}
