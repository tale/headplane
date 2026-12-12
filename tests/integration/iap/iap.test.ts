import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

import { exportJWK, generateKeyPair, SignJWT } from "jose";
import type { JWK } from "jose";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { createJwtAuthService } from "~/server/web/jwt-auth";

const AUDIENCE = "/projects/123456789/global/backendServices/987654321";
const ISSUER = "https://cloud.google.com/iap";
const HEADER = "x-goog-iap-jwt-assertion";
const KID = "test-key";

let privateKey: CryptoKey;
let jwk: JWK;
let jwksUrl: string;
let fetches = 0;

// The unit tests inject a key resolver, so only this file exercises
// createRemoteJWKSet: fetching and caching over real HTTP.
const server = createServer((_req, res) => {
  fetches += 1;
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify({ keys: [jwk] }));
});

beforeAll(async () => {
  const keys = await generateKeyPair("ES256");
  privateKey = keys.privateKey;
  jwk = { ...(await exportJWK(keys.publicKey)), kid: KID, alg: "ES256", use: "sig" };

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  jwksUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/jwks`;
});

afterAll(() => {
  server.close();
});

async function signAssertion(subject = "accounts.google.com:1155") {
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({ email: "ada@example.com" })
    .setProtectedHeader({ alg: "ES256", kid: KID })
    .setSubject(subject)
    .setIssuer(ISSUER)
    .setAudience(AUDIENCE)
    .setIssuedAt(now)
    .setExpirationTime(now + 600)
    .sign(privateKey);
}

function createService(jwksEndpoint = jwksUrl) {
  return createJwtAuthService({
    header: HEADER,
    issuer: ISSUER,
    audience: AUDIENCE,
    jwksEndpoint,
  });
}

function requestWith(assertion: string): Request {
  return new Request("https://headplane.example.com/machines", {
    headers: { [HEADER]: assertion },
  });
}

describe("JWT auth against a live JWKS endpoint", () => {
  test("verifies an assertion with a published key", async () => {
    const before = fetches;
    const result = await createService().authenticate(requestWith(await signAssertion()));

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.value.subject).toBe(`jwt:${ISSUER}:accounts.google.com:1155`);
    expect(fetches).toBeGreaterThan(before);
  });

  test("does not refetch the key set for every request", async () => {
    const service = createService();

    await service.authenticate(requestWith(await signAssertion("accounts.google.com:a")));
    const afterFirst = fetches;
    await service.authenticate(requestWith(await signAssertion("accounts.google.com:b")));

    expect(fetches).toBe(afterFirst);
  });

  test("rejects when the endpoint is unreachable", async () => {
    // Port 1 on loopback refuses connections rather than hanging.
    const service = createService("http://127.0.0.1:1/jwks");
    const result = await service.authenticate(requestWith(await signAssertion()));

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("invalid_assertion");
  });
});
