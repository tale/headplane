import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { loader as appLoader } from "~/layout/app";
import { loader as machinesLoader } from "~/routes/machines/overview";
import { loader as settingsLoader } from "~/routes/settings/layout";
import type { Role } from "~/server/web/roles";

import { createTailnet, type Tailnet } from "../../harness/tailnet";
import { type TestApp } from "../../support/app";

// Viewers make their own auth keys but can't manage machines or read settings.
// The navigation and the machines page must still lead them to Settings > Auth keys.
describe("self-service auth keys are reachable", () => {
  let tailnet: Tailnet;
  let app: TestApp;
  const cookies = new Map<Role, string>();

  beforeAll(async () => {
    tailnet = await createTailnet();
    app = await tailnet.headplane();
    for (const role of ["owner", "auditor", "viewer", "member"] as const) {
      cookies.set(role, (await app.signIn(role)).cookie);
    }
  });

  afterAll(async () => {
    await tailnet?.dispose();
  });

  async function access(role: Role) {
    const data = (await app.call(appLoader, "/", { as: cookies.get(role) })) as {
      access: { settings: boolean; authKeys: boolean };
    };
    return data.access;
  }

  test("the Settings tab is open to anyone who can make auth keys", async () => {
    expect(await access("owner")).toMatchObject({ settings: true, authKeys: true });
    expect(await access("auditor")).toMatchObject({ settings: true, authKeys: true });
    expect(await access("viewer")).toMatchObject({ settings: false, authKeys: true });
    expect(await access("member")).toMatchObject({ settings: false, authKeys: false });
  });

  test("a viewer's Settings sidebar holds only auth keys", async () => {
    const viewer = (await app.call(settingsLoader, "/settings/auth-keys", {
      as: cookies.get("viewer"),
    })) as { canReadFeatures: boolean; hasRestrictions: boolean };
    expect(viewer).toMatchObject({
      canReadFeatures: false,
      hasRestrictions: false,
    });

    const auditor = (await app.call(settingsLoader, "/settings/auth-keys", {
      as: cookies.get("auditor"),
    })) as { canReadFeatures: boolean };
    expect(auditor.canReadFeatures).toBe(true);
  });

  test("Add machine offers auth keys to a viewer, registering only to machine managers", async () => {
    type Data = { writable: boolean; preAuth: boolean };
    const viewer = (await app.call(machinesLoader, "/machines", {
      as: cookies.get("viewer"),
    })) as Data;
    expect(viewer).toMatchObject({ writable: false, preAuth: true });

    const auditor = (await app.call(machinesLoader, "/machines", {
      as: cookies.get("auditor"),
    })) as Data;
    expect(auditor).toMatchObject({ writable: false, preAuth: true });

    const owner = (await app.call(machinesLoader, "/machines", {
      as: cookies.get("owner"),
    })) as Data;
    expect(owner).toMatchObject({ writable: true, preAuth: true });
  });
});
