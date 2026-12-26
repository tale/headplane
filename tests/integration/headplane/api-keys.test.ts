import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest";

import { action, loader } from "~/routes/settings/api-keys/overview";
import { apiKeyMatchesPrefix } from "~/utils/api-key";

import { createTailnet, type Tailnet } from "../../harness/tailnet";
import { statusOf, type TestApp } from "../../support/app";

// One Headscale for the file, so each test creates its own disposable keys.
let tailnet: Tailnet;
let app: TestApp;
const serverKey = () => tailnet.server.apiKey;

beforeAll(async () => {
  tailnet = await createTailnet();
});

afterAll(async () => {
  await tailnet?.dispose();
});

beforeEach(async () => {
  app = await tailnet.headplane();
});

type LoaderData = Awaited<ReturnType<typeof loader>>;

async function list(as: string): Promise<LoaderData["keys"]> {
  const result = await app.call(loader, "/settings/api-keys", { as });
  expect(statusOf(result)).toBe(200);
  return (result as LoaderData).keys;
}

function callAction(as: string | undefined, form: Record<string, string>) {
  return app.call(action, "/settings/api-keys", { as, form });
}

// A key created through the action, with its listed prefix.
async function createKey(cookie: string) {
  const result = await callAction(cookie, { intent: "create", expiry: "90" });
  expect(statusOf(result)).toBe(200);
  const secret = (result as { data: { key: string } }).data.key;
  const prefix = (await app.api.apiKeys.list()).find((k) =>
    apiKeyMatchesPrefix(secret, k.prefix),
  )?.prefix;
  expect(prefix).toBeDefined();
  return { secret, prefix: prefix! };
}

function formError(result: unknown) {
  return (result as { data: { errors: { form?: string } } }).data.errors.form;
}

describe("API key permissions", () => {
  test("the owner can list keys, admins and members can't", async () => {
    const { cookie } = await app.signIn("owner");
    const keys = await list(cookie);
    expect(keys.some((key) => key.isServerKey)).toBe(true);

    for (const role of ["admin", "member"] as const) {
      const result = await app.call(loader, "/settings/api-keys", {
        as: (await app.signIn(role)).cookie,
      });
      expect(statusOf(result), role).toBe(403);
    }
  });

  test.for(["create", "expire", "delete"] as const)("only owners can %s", async (intent) => {
    const { prefix } = await createKey((await app.signIn("owner")).cookie);
    const form = { intent, expiry: "90", prefix };

    expect(statusOf(await callAction(undefined, form)), "signed out").not.toBe(200);
    for (const role of ["admin", "member"] as const) {
      expect(statusOf(await callAction((await app.signIn(role)).cookie, form)), role).toBe(403);
    }
  });
});

describe("managing API keys", () => {
  test("a created key works against Headscale and is listed by prefix", async () => {
    const { cookie } = await app.signIn("owner");
    const { secret, prefix } = await createKey(cookie);

    const listedByNewKey = await tailnet.headscale.client(secret).apiKeys.list();
    expect(listedByNewKey.map((key) => key.prefix)).toContain(prefix);
    expect((await list(cookie)).map((key) => key.prefix)).toContain(prefix);
  });

  test("the owner can expire and then delete a key", async () => {
    const { cookie } = await app.signIn("owner");
    const { secret, prefix } = await createKey(cookie);

    expect(statusOf(await callAction(cookie, { intent: "expire", prefix }))).toBe(200);
    const expired = (await list(cookie)).find((key) => key.prefix === prefix);
    expect(expired?.expired).toBe(true);
    // The secret stops working as soon as it expires, even before deletion.
    await expect(tailnet.headscale.client(secret).apiKeys.list()).rejects.toThrow();

    expect(statusOf(await callAction(cookie, { intent: "delete", prefix }))).toBe(200);
    expect((await list(cookie)).map((key) => key.prefix)).not.toContain(prefix);
  });

  test("expiring or deleting a key that's gone is a 404, not a no-op", async () => {
    const { cookie } = await app.signIn("owner");

    for (const intent of ["expire", "delete"] as const) {
      const result = await callAction(cookie, { intent, prefix: "hskey-api-doesnotexist" });
      expect(statusOf(result), intent).toBe(404);
    }
  });
});

describe("protected keys", () => {
  test("an SSO session can't expire or delete Headplane's configured key", async () => {
    const { cookie } = await app.signIn("owner");
    const server = (await list(cookie)).find((key) => key.isServerKey);
    expect(server).toBeDefined();

    for (const intent of ["expire", "delete"] as const) {
      const result = await callAction(cookie, { intent, prefix: server!.prefix });
      expect(statusOf(result), intent).toBe(409);
      expect(formError(result)).toMatch(/Headplane's configured API key/);
    }

    // Still active afterwards.
    expect(await tailnet.headscale.client(serverKey()).users.list()).toEqual([]);
    const after = (await app.api.apiKeys.list()).find((k) => k.prefix === server!.prefix);
    expect(new Date(after!.expiration!).getTime()).toBeGreaterThan(Date.now());
  });

  test("an API key session can't expire or delete the key it signed in with", async () => {
    const { secret, prefix } = await createKey((await app.signIn("owner")).cookie);
    const { cookie } = await app.signInWithApiKey(secret);

    const mine = (await list(cookie)).find((key) => key.prefix === prefix);
    expect(mine).toMatchObject({ isSessionKey: true, isServerKey: false });

    for (const intent of ["expire", "delete"] as const) {
      const result = await callAction(cookie, { intent, prefix });
      expect(statusOf(result), intent).toBe(409);
      expect(formError(result)).toMatch(/signed in with this API key/);
    }

    // Still active afterwards.
    expect(await tailnet.headscale.client(secret).users.list()).toEqual([]);
    const after = (await app.api.apiKeys.list()).find((k) => k.prefix === prefix);
    expect(new Date(after!.expiration!).getTime()).toBeGreaterThan(Date.now());
  });

  test("a padded configured API key is still protected in the loader and action", async () => {
    const padded = await tailnet.headplane({
      config: { headscale: { api_key: `  ${serverKey()}  ` } },
    });
    const { cookie } = await padded.signIn("owner");
    const data = (await padded.call(loader, "/settings/api-keys", { as: cookie })) as LoaderData;
    const server = data.keys.find((key) => key.isServerKey);
    expect(server).toBeDefined();

    const result = await padded.call(action, "/settings/api-keys", {
      as: cookie,
      form: { intent: "expire", prefix: server!.prefix },
    });
    expect(statusOf(result)).toBe(409);
    expect(formError(result)).toMatch(/Headplane's configured API key/);
  });

  test("the loader marks protected keys and never exposes a key", async () => {
    const { cookie: owner } = await app.signIn("owner");
    const { secret, prefix } = await createKey(owner);
    const { cookie: session } = await app.signInWithApiKey(secret);

    const result = await app.call(loader, "/settings/api-keys", { as: session });
    expect(statusOf(result)).toBe(200);
    const data = result as LoaderData;
    const serialized = JSON.stringify(data);

    expect(data.keys.find((key) => key.prefix === prefix)).toMatchObject({
      isSessionKey: true,
      isServerKey: false,
    });
    expect(data.keys.find((key) => key.isServerKey)).toMatchObject({
      isSessionKey: false,
      isServerKey: true,
    });
    expect(data.keys.filter((key) => key.isServerKey)).toHaveLength(1);
    expect(data.keys.filter((key) => key.isSessionKey)).toHaveLength(1);

    for (const key of data.keys) {
      expect(Object.keys(key).sort()).toEqual(
        [
          "createdAt",
          "expired",
          "expiration",
          "id",
          "isServerKey",
          "isSessionKey",
          "lastSeen",
          "prefix",
        ].sort(),
      );
    }
    expect(serialized).not.toContain(secret);
    expect(serialized).not.toContain(serverKey());
    // Newest first.
    const created = data.keys.map((key) => Date.parse(key.createdAt));
    expect(created).toEqual([...created].sort((a, b) => b - a));
  });
});
