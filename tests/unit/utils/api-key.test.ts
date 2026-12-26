import { describe, expect, test } from "vitest";

import { apiKeyMatchesPrefix, normalizeApiKeyPrefixForMutation } from "~/utils/api-key";

// Headscale 0.28+ keys are "hskey-api-" + a 12-character prefix + "-" + the secret.
const secret = "hskey-api-abc123def456-abcdefghijklmnopqrstuvwxyz0123456789";
// Headscale 0.27 keys are "<7-char prefix>.<secret>".
const legacy = "abcdefg.1234567890abcdef";

describe("apiKeyMatchesPrefix", () => {
  test("matches the asterisked prefix Headscale 0.28+ lists", () => {
    expect(apiKeyMatchesPrefix(secret, "hskey-api-abc123def456-***")).toBe(true);
  });

  test("matches a modern configured key with leading whitespace or padding", () => {
    expect(apiKeyMatchesPrefix(`  ${secret}  `, "hskey-api-abc123def456-***")).toBe(true);
    expect(apiKeyMatchesPrefix(`padding-${secret}`, "hskey-api-abc123def456-***")).toBe(true);
  });

  test("matches both 0.27 bare prefixes and 0.28+ masked legacy prefixes", () => {
    expect(apiKeyMatchesPrefix(legacy, "abcdefg")).toBe(true);
    expect(apiKeyMatchesPrefix(legacy, "abcdefg***")).toBe(true);
  });

  test("refuses a key the prefix doesn't belong to", () => {
    expect(apiKeyMatchesPrefix(secret, "hskey-api-zzz999xxx888-***")).toBe(false);
    expect(apiKeyMatchesPrefix(legacy, "hijklmn")).toBe(false);
    expect(apiKeyMatchesPrefix("prefix-without-marker", "hskey-api-abc123def456-***")).toBe(false);
  });

  test("refuses an empty prefix, which every key would match", () => {
    expect(apiKeyMatchesPrefix(secret, "")).toBe(false);
    expect(apiKeyMatchesPrefix(secret, "***")).toBe(false);
  });
});

describe("normalizeApiKeyPrefixForMutation", () => {
  test("strips trailing mask from migrated legacy prefixes only", () => {
    expect(normalizeApiKeyPrefixForMutation("abcdefg***")).toBe("abcdefg");
    expect(normalizeApiKeyPrefixForMutation("abcdefg")).toBe("abcdefg");
    expect(normalizeApiKeyPrefixForMutation("hskey-api-abc123def456-***")).toBe(
      "hskey-api-abc123def456-***",
    );
  });
});
