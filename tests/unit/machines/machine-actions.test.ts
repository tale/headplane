import { expect, test, vi } from "vitest";

import { machineAction } from "~/routes/machines/machine-actions";
import { authContext, headscaleLiveStoreContext, requestApiContext } from "~/server/context";
import type { Role } from "~/server/web/roles";

import { createTestAuth } from "../auth/create-auth";

async function submit(role: Role, action: string, fields: Record<string, string> = {}) {
  const { auth } = createTestAuth();
  const principal = {
    kind: "oidc",
    user: { id: "u1", subject: "sub", role, headscaleUserId: "1" },
  };
  const write = vi.fn(async () => {});
  const nodes = {
    get: async () => ({ id: "5", tags: [], approvedRoutes: [], user: { id: "1" } }),
    rename: write,
    delete: write,
    expire: write,
    toggleExpiry: write,
    setTags: write,
    approveRoutes: write,
    reassignUser: write,
  };

  const values = new Map<unknown, unknown>([
    [authContext, auth],
    [requestApiContext, async () => ({ principal, api: { nodes } })],
    [headscaleLiveStoreContext, { refresh: async () => {} }],
  ]);

  const status = await machineAction({
    request: new Request("http://localhost/machines", {
      method: "POST",
      body: new URLSearchParams({ action_id: action, node_id: "5", ...fields }),
    }),
    context: { get: (key: unknown) => values.get(key) },
  } as any).then(
    () => 200,
    (error) => error.init?.status,
  );

  return { status, isChanged: write.mock.calls.length > 0 };
}

const allowed = { status: 200, isChanged: true };
const denied = { status: 403, isChanged: false };

test.for<[string, Record<string, string>]>([
  ["rename", { name: "laptop" }],
  ["expire", {}],
  ["delete", {}],
])("a viewer can %s their own machine", async ([action, fields]) => {
  expect(await submit("viewer", action, fields)).toEqual(allowed);
  expect(await submit("member", action, fields)).toEqual(denied);
});

test.for<[string, Record<string, string>]>([
  ["toggle_expiry", { disableExpiry: "true" }],
  ["update_tags", { tags: "tag:prod" }],
  ["update_routes", { routes: "10.0.0.0/8", enabled: "true" }],
  ["reassign", { user_id: "2" }],
])("%s needs permission to manage machines, even on an owned one", async ([action, fields]) => {
  expect(await submit("viewer", action, fields)).toEqual(denied);
  expect(await submit("it_admin", action, fields)).toEqual(allowed);
});
