import { describe, expect, test } from "vitest";

import {
  parseEmailVerifiedClaim,
  parseGroupsClaim,
  type RestrictionClaims,
  type SignInRestrictions,
  signInRefusal,
} from "~/server/oidc/restrictions";

const none: SignInRestrictions = {
  allowedDomains: [],
  allowedGroups: [],
  allowedUsers: [],
  requireVerifiedEmail: true,
};

const alice: RestrictionClaims = {
  email: "alice@example.com",
  emailVerified: true,
  groups: ["staff"],
};

const allowed = (restrictions: Partial<SignInRestrictions>, claims: Partial<RestrictionClaims>) =>
  signInRefusal({ ...none, ...restrictions }, { ...alice, ...claims }) === undefined;

describe("sign-in restrictions", () => {
  test("empty lists allow anyone, verified or not", () => {
    expect(allowed({}, { email: undefined, emailVerified: false, groups: [] })).toBe(true);
  });

  test("domains match exactly on what follows the last @", () => {
    const domains = { allowedDomains: ["example.com"] };

    expect(allowed(domains, {})).toBe(true);
    expect(allowed(domains, { email: "alice@sub.example.com" })).toBe(false);
    expect(allowed(domains, { email: "alice@EXAMPLE.com" })).toBe(false);
    expect(allowed(domains, { email: "alice@evil.com@example.com" })).toBe(true);
    expect(allowed(domains, { email: "example.com" })).toBe(false);
    expect(allowed(domains, { email: undefined })).toBe(false);
  });

  test("users match the whole email exactly", () => {
    const users = { allowedUsers: ["alice@example.com"] };

    expect(allowed(users, {})).toBe(true);
    expect(allowed(users, { email: "Alice@example.com" })).toBe(false);
    expect(allowed(users, { email: undefined })).toBe(false);
  });

  test("groups need one exact match, and no claim means no groups", () => {
    const groups = { allowedGroups: ["admins", "staff"] };

    expect(allowed(groups, {})).toBe(true);
    expect(allowed(groups, { groups: ["Staff"] })).toBe(false);
    expect(allowed(groups, { groups: [] })).toBe(false);
  });

  test("an unverified email fails email checks only when verification is required", () => {
    const unverified = { emailVerified: false };

    expect(allowed({ allowedDomains: ["example.com"] }, unverified)).toBe(false);
    expect(allowed({ allowedUsers: ["alice@example.com"] }, unverified)).toBe(false);
    expect(allowed({ allowedGroups: ["staff"] }, unverified)).toBe(true);
    expect(
      allowed({ allowedDomains: ["example.com"], requireVerifiedEmail: false }, unverified),
    ).toBe(true);
  });

  test("every set list has to pass", () => {
    const all = { allowedDomains: ["example.com"], allowedGroups: ["admins"] };

    expect(allowed(all, {})).toBe(false);
    expect(allowed(all, { groups: ["admins"] })).toBe(true);
  });
});

describe("restriction claims", () => {
  test("a single group sent as a string counts as one group", () => {
    expect(parseGroupsClaim("staff")).toEqual(["staff"]);
    expect(parseGroupsClaim(["staff", 7, null])).toEqual(["staff"]);
    expect(parseGroupsClaim({ staff: true })).toBeUndefined();
  });

  test("email_verified accepts booleans and Go's boolean strings only", () => {
    expect(parseEmailVerifiedClaim(true)).toBe(true);
    expect(parseEmailVerifiedClaim("True")).toBe(true);
    expect(parseEmailVerifiedClaim("1")).toBe(true);
    expect(parseEmailVerifiedClaim("yes")).toBe(false);
    expect(parseEmailVerifiedClaim(1)).toBe(false);
    expect(parseEmailVerifiedClaim(undefined)).toBe(false);
  });
});
