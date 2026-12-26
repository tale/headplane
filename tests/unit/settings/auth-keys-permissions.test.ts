import { expect, test, vi } from "vitest";

import { authKeysAction } from "~/routes/settings/auth-keys/actions";
import { authContext } from "~/server/context";
import type { Role } from "~/server/web/roles";

import { createTestAuth } from "../auth/create-auth";

const alice = { id: "1", name: "alice" };
const bob = { id: "2", name: "bob" };
const keys = [
  { id: "10", key: "alice-key", user: alice },
  { id: "20", key: "bob-key", user: bob },
];

async function submit(role: Role, fields: Record<string, string>) {
  const { auth } = createTestAuth();
  const principal = {
    kind: "oidc",
    user: { id: "u1", subject: "sub", role, headscaleUserId: alice.id },
  };

  const create = vi.fn(async () => ({ key: "new" }));
  const expire = vi.fn(async () => {});
  const api = {
    users: { list: async ({ id }: { id: string }) => [alice, bob].filter((u) => u.id === id) },
    preAuthKeys: {
      create,
      expire,
      listForUser: async (id: string) => keys.filter((key) => key.user.id === id),
    },
  };

  const status = await authKeysAction({
    request: new Request("http://localhost/settings/auth-keys", {
      method: "POST",
      body: new URLSearchParams(fields),
    }),
    context: {
      get: (key: unknown) => (key === authContext ? auth : async () => ({ principal, api })),
    },
  } as any).then(
    (result) => result.init?.status ?? 200,
    (error) => error.init?.status,
  );

  return { status, isChanged: create.mock.calls.length + expire.mock.calls.length > 0 };
}

const add = { action_id: "add_preauthkey", expiry: "1", reusable: "off", ephemeral: "off" };
const expire = { action_id: "expire_preauthkey", key: "unused" };

test.for<[string, Record<string, string>, number]>([
  ["create a key for themselves", { ...add, user_id: alice.id }, 200],
  ["create a key for someone else", { ...add, user_id: bob.id }, 403],
  ["create a tag-only key", { ...add, acl_tags: "tag:prod" }, 403],
  ["tag their own key", { ...add, user_id: alice.id, acl_tags: "tag:prod" }, 403],
  ["expire their own key", { ...expire, key_id: "10", user_id: alice.id }, 200],
  ["expire someone else's key as their own", { ...expire, key_id: "20", user_id: alice.id }, 404],
])("a viewer trying to %s", async ([, fields, status]) => {
  expect(await submit("viewer", fields)).toEqual({ status, isChanged: status === 200 });
});

test("an admin can still create tag-only keys", async () => {
  const result = await submit("admin", { ...add, acl_tags: "tag:prod" });
  expect(result).toEqual({ status: 200, isChanged: true });
});
