import { expect, test } from "vitest";

import { userAction } from "~/routes/users/user-actions";
import { authContext, requestApiContext } from "~/server/context";

import { createTestAuth } from "../auth/create-auth";

async function reassign(newRole: string) {
  const { auth } = createTestAuth();
  await auth.findOrCreateUser("owner");
  const userId = await auth.findOrCreateUser("admin", undefined, { initialRole: "it_admin" });
  const cookie = await auth.createOidcSession(userId, { name: "Admin" });

  const status = await userAction({
    request: new Request("http://localhost/users", {
      method: "POST",
      headers: { cookie: cookie.split(";")[0] },
      body: new URLSearchParams({
        action_id: "reassign_user",
        headplane_user_id: userId,
        new_role: newRole,
      }),
    }),
    context: {
      get: (key: unknown) => {
        if (key === authContext) return auth;
        if (key === requestApiContext) return async () => ({ api: {} });
        return undefined;
      },
    },
  } as any).then(
    () => 200,
    (error) => error.init?.status,
  );

  const user = (await auth.listUsers()).find(({ id }) => id === userId);
  return { status, role: user?.role };
}

test("changing a role can't make anyone an owner", async () => {
  expect(await reassign("owner")).toEqual({ status: 400, role: "it_admin" });
  expect(await reassign("toString")).toEqual({ status: 400, role: "it_admin" });
  expect(await reassign("viewer")).toEqual({ status: 200, role: "viewer" });
});
