import { expect, test } from "vitest";

import { loader } from "~/routes/settings/auth-keys/overview";
import {
  appConfigContext,
  authContext,
  headscaleLiveStoreContext,
  requestApiContext,
} from "~/server/context";
import type { Role } from "~/server/web/roles";

import { createTestAuth } from "../auth/create-auth";

const alice = { id: "1", name: "alice" };
const bob = { id: "2", name: "bob" };
const all = [
  { id: "10", key: "alice-key", user: alice },
  { id: "20", key: "bob-key", user: bob },
  { id: "30", key: "tag-key", user: null },
];

async function visibleKeys(role: Role, hasListAll: boolean) {
  const { auth } = createTestAuth();
  const principal = {
    kind: "oidc",
    user: { id: "u1", subject: "sub", role, headscaleUserId: alice.id },
  };

  const preAuthKeys = {
    listAll: hasListAll ? async () => all : undefined,
    listForUser: async (id: string) => all.filter((key) => key.user?.id === id),
  };

  const values = new Map<unknown, unknown>([
    [authContext, auth],
    [appConfigContext, { headscale: { url: "http://headscale" } }],
    [requestApiContext, async () => ({ principal, api: { preAuthKeys } })],
    [headscaleLiveStoreContext, { get: async () => ({ data: [alice, bob] }) }],
  ]);

  const data = await loader({
    request: new Request("http://localhost/settings/auth-keys"),
    context: { get: (key: unknown) => values.get(key) },
  } as any);

  return {
    keys: data.keys.flatMap(({ preAuthKeys }) => preAuthKeys.map((key) => key.key)),
    users: data.users.map((user) => user.name),
  };
}

test.for([true, false])(
  "auth keys are limited to what the role may manage (list all: %s)",
  async (hasListAll) => {
    const own = { keys: ["alice-key"], users: ["alice"] };
    expect(await visibleKeys("viewer", hasListAll)).toEqual(own);
    expect(await visibleKeys("auditor", hasListAll)).toEqual(own);
    expect(await visibleKeys("member", hasListAll)).toEqual({ keys: [], users: [] });

    const admin = await visibleKeys("admin", hasListAll);
    expect(admin.users).toEqual(["alice", "bob"]);
    expect(admin.keys).toEqual(expect.arrayContaining(["alice-key", "bob-key"]));
  },
);
