import { describe, expect, test } from "vitest";

import {
  classifyWaitingRequest,
  normalizeRegistrationKey,
  normalizeSshCheckId,
} from "~/utils/register-key";

const suffix = "ABCDEFGHIJKLMNOPQRSTUVWX";
const key = `hskey-authreq-${suffix}`;
const legacyKey = "mkey:0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ";

describe("normalizeRegistrationKey", () => {
  test("keeps full registration keys", () => {
    expect(normalizeRegistrationKey(key)).toBe(key);
  });

  test("keeps legacy machine keys", () => {
    expect(normalizeRegistrationKey(legacyKey)).toBe(legacyKey);
  });

  test("trims surrounding whitespace", () => {
    expect(normalizeRegistrationKey(`  ${key}\n`)).toBe(key);
  });

  test("extracts keys from registration URLs", () => {
    expect(normalizeRegistrationKey(`https://headscale.example.com/register/${key}`)).toBe(key);
  });

  test("extracts legacy machine keys from registration URLs", () => {
    expect(normalizeRegistrationKey(`https://headscale.example.com/register/${legacyKey}`)).toBe(
      legacyKey,
    );
  });

  test("extracts keys from registration URLs with trailing URL parts", () => {
    expect(normalizeRegistrationKey(`https://headscale.example.com/register/${key}?foo=bar`)).toBe(
      key,
    );
  });

  test("extracts auth request keys from URLs with trailing punctuation", () => {
    expect(normalizeRegistrationKey(`https://headscale.example.com/register/${key}.`)).toBe(key);
  });

  test("accepts suffix-only input as a fallback", () => {
    expect(normalizeRegistrationKey(suffix)).toBe(key);
  });

  test("does not require an exact suffix length for full keys", () => {
    const longerKey = `${key}YZ12`;
    expect(normalizeRegistrationKey(longerKey)).toBe(longerKey);
  });

  test("rejects empty or unrelated input", () => {
    expect(normalizeRegistrationKey("   ")).toBeNull();
    expect(normalizeRegistrationKey("not-a-registration-key")).toBeNull();
    expect(normalizeRegistrationKey("hskey-authreq-short")).toBeNull();
    expect(normalizeRegistrationKey("https://headscale.example.com/register/not-a-key")).toBeNull();
  });
});

describe("normalizeSshCheckId", () => {
  test("keeps an SSH check's ID", () => {
    expect(normalizeSshCheckId(`  ${key}\n`)).toBe(key);
  });

  test("extracts the ID from the banner of a Tailscale SSH check", () => {
    expect(
      normalizeSshCheckId(
        `# Headscale SSH requires an additional check.\n# To authenticate, visit: https://headscale.example.com/auth/${key}\n`,
      ),
    ).toBe(key);
  });

  test("extracts the ID from a URL-encoded auth link", () => {
    expect(
      normalizeSshCheckId(`https://headscale.example.com/auth/${encodeURIComponent(key)}?x=1`),
    ).toBe(key);
  });

  test("refuses a registration link, which approving would not admit", () => {
    expect(normalizeSshCheckId(`https://headscale.example.com/register/${key}`)).toBeNull();
  });

  test("rejects legacy machine keys and other text", () => {
    expect(normalizeSshCheckId(legacyKey)).toBeNull();
    expect(normalizeSshCheckId(suffix)).toBeNull();
    expect(normalizeSshCheckId("https://headscale.example.com/auth/%E0%A4%A")).toBeNull();
    expect(normalizeSshCheckId("")).toBeNull();
  });
});

describe("classifyWaitingRequest", () => {
  test("a registration link or legacy key is a machine waiting to register", () => {
    expect(classifyWaitingRequest(`https://headscale.example.com/register/${key}`)).toEqual({
      kind: "register",
      key,
    });
    expect(classifyWaitingRequest(legacyKey)).toEqual({ kind: "register", key: legacyKey });
  });

  test("an auth link or the SSH client's banner is an SSH check", () => {
    expect(classifyWaitingRequest(`https://headscale.example.com/auth/${key}`)).toEqual({
      kind: "ssh-check",
      id: key,
    });
    expect(
      classifyWaitingRequest(`# To authenticate, visit: https://headscale.example.com/auth/${key}`),
    ).toEqual({ kind: "ssh-check", id: key });
  });

  test("a bare ID could be either", () => {
    expect(classifyWaitingRequest(` ${key} `)).toEqual({ kind: "either", id: key });
  });

  test("anything else is nothing", () => {
    expect(classifyWaitingRequest("")).toBeNull();
    expect(classifyWaitingRequest("hello")).toBeNull();
    expect(classifyWaitingRequest("https://headscale.example.com/register/nope")).toBeNull();
  });
});
