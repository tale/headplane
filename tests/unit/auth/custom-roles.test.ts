import { RouterContextProvider } from "react-router";
import { expect, test } from "vitest";

import { rolesAction } from "~/routes/users/roles-actions";
import { headplaneConfig } from "~/server/config/config-schema";
import { appConfigContext, authContext, dbContext } from "~/server/context";
import { customRoles } from "~/server/db/schema";
import { grantsFor } from "~/server/web/auth";
import { Capabilities, roleTemplate } from "~/server/web/roles";

import { statusOf } from "../../support/app";
import { createTestAuth } from "./create-auth";

test("custom role writes require an admin and update existing sessions without granting global access", async () => {
  const { auth, db } = createTestAuth();
  const config = headplaneConfig.assert({
    server: { cookie_secret: "x".repeat(32) },
    headscale: { url: "http://headscale.test" },
  });

  const owner = await auth.findOrCreateUser("owner");
  const employee = await auth.findOrCreateUser("employee");
  const ownerCookie = (await auth.createOidcSession(owner, { name: "Owner" })).split(";")[0];
  const employeeCookie = (await auth.createOidcSession(employee, { name: "Employee" })).split(
    ";",
  )[0];
  const url = new URL("http://headplane.test/admin/users/roles");

  async function submit(fields: Record<string, string | string[]>, cookie = ownerCookie) {
    const body = new URLSearchParams();
    for (const [name, values] of Object.entries(fields)) {
      for (const value of [values].flat()) body.append(name, value);
    }
    const context = new RouterContextProvider();
    context.set(appConfigContext, config);
    context.set(authContext, auth);
    context.set(dbContext, db);
    return rolesAction({
      request: new Request(url, { method: "POST", body, headers: { cookie } }),
      params: {},
      context,
      url,
      pattern: "/users/roles",
    });
  }

  const create = { intent: "create", name: "Enrollment", permissions: "keys.create:own" };
  expect(statusOf(await submit(create, employeeCookie))).toBe(403);
  expect(statusOf(await submit({ ...create, permissions: "write_users" }))).toBe(400);
  expect(statusOf(await submit({ ...create, permissions: "devices.rename:own" }))).toBe(400);
  expect(statusOf(await submit(create))).toBe(200);
  expect(statusOf(await submit(create))).toBe(409);
  const [role] = await db.select().from(customRoles);
  const role_id = role.id;
  for (const subject of ["proxy:employee", "jwt:issuer:employee"]) {
    const id = await auth.findOrCreateUser(subject);
    expect(await auth.reassignUser(id, role_id)).toBe(false);
    expect(await auth.reassignUser(id, "personal")).toBe(false);
    expect(await auth.reassignUser(id, "viewer")).toBe(true);
  }
  expect(await auth.reassignUser(owner, role_id)).toBe(false);
  expect(await auth.reassignUser(employee, role_id)).toBe(true);
  expect(statusOf(await submit({ intent: "delete", role_id }))).toBe(409);

  const session = () => auth.require(new Request(url, { headers: { cookie: employeeCookie } }));
  expect(grantsFor(await session())).toEqual({ "keys.create": "own" });
  const update = {
    intent: "update",
    role_id,
    name: "Devices",
    permissions: ["devices.read:all", "devices.rename:own", "roles.manage:all", "dns.read:all"],
  };
  expect(statusOf(await submit(update, employeeCookie))).toBe(403);
  expect(statusOf(await submit(update))).toBe(200);
  expect(await auth.reassignUser(employee, role_id, roleTemplate("viewer"))).toBe(false);

  const principal = await session();
  expect(await auth.roleForSubject("employee")).toBe(role_id);
  expect(grantsFor(principal)["devices.rename"]).toBe("own");
  expect(auth.can(principal, Capabilities.read_network)).toBe(true);
  expect(auth.can(principal, Capabilities.write_network)).toBe(false);
  expect(statusOf(await submit(update, employeeCookie))).toBe(403);
  expect(statusOf(await submit({ ...create, name: "Elevation" }, employeeCookie))).toBe(403);
  expect(
    statusOf(
      await submit({ ...create, name: "Readers", permissions: "devices.read:own" }, employeeCookie),
    ),
  ).toBe(200);
  expect(auth.can(principal, Capabilities.write_machines)).toBe(false);
  expect(auth.can(principal, Capabilities.read_users)).toBe(false);
  expect(auth.can(principal, Capabilities.ui_access)).toBe(false);

  await auth.findOrCreateUser("employee", {}, { syncRole: "viewer" });
  expect(await auth.roleForSubject("employee")).toBe("viewer");
  expect(await auth.reassignUser(employee, "member")).toBe(true);
  expect(statusOf(await submit({ intent: "delete", role_id }))).toBe(200);
  expect(await auth.reassignUser(employee, role_id)).toBe(false);
  expect(auth.can(await session(), Capabilities.personal_access)).toBe(false);
});

test("viewer templates keep owner-only device actions separate from directory visibility", () => {
  const viewer = roleTemplate("viewer");
  expect(viewer["devices.read"]).toBe("all");
  expect(viewer["devices.rename"]).toBe("own");
  expect(viewer["devices.delete"]).toBe("own");
  expect(viewer["devices.expire"]).toBe("own");
  expect(viewer["devices.tags"]).toBeUndefined();
  expect(viewer["devices.routes"]).toBeUndefined();
});
