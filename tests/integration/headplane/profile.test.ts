import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { action, loader } from "~/routes/profile";
import { parseServerVersion, gte } from "~/server/headscale/api/server-version";

import { createTailnet, type Tailnet } from "../../harness/tailnet";
import { LATEST_HEADSCALE } from "../../harness/versions";
import { statusOf, type TestApp } from "../../support/app";

const canUpdateUsers = gte(parseServerVersion(LATEST_HEADSCALE), "0.30.0");

describe("editing your own profile", () => {
  let tailnet: Tailnet;
  let app: TestApp;

  beforeAll(async () => {
    tailnet = await createTailnet();
    app = await tailnet.headplane();
    await app.signIn("owner");
  });

  afterAll(async () => {
    await tailnet?.dispose();
  });

  async function linkedMember(name: string) {
    const user = await tailnet.user(name);
    const member = await app.signIn("member");
    await app.ctx.auth.linkHeadscaleUser(member.userId, user.id);
    return { ...member, user };
  }

  function update(as: string | undefined, form: Record<string, string>) {
    return app.call(action, "/profile", { as, form: { intent: "update", ...form } });
  }

  test("needs a signed-in account linked to a Headscale user", async () => {
    const unlinked = await app.signIn("member");

    expect(statusOf(await update(undefined, { display_name: "Nobody" }))).not.toBe(200);
    expect(statusOf(await app.call(loader, "/profile"))).toBe(302);
    expect(statusOf(await update(unlinked.cookie, { display_name: "Nobody" }))).toBe(403);
    expect(statusOf(await app.call(loader, "/profile", { as: unlinked.cookie }))).toBe(302);
  });

  test.skipIf(canUpdateUsers)("is read-only on Headscale without user updates", async () => {
    const member = await linkedMember("grace@");

    expect(await app.call(loader, "/profile", { as: member.cookie })).toMatchObject({
      readOnlyReason: "Editing your profile needs Headscale 0.30.0 or newer.",
      user: { name: "grace@" },
    });
    expect(statusOf(await update(member.cookie, { display_name: "Grace" }))).toBe(403);
  });

  test.runIf(canUpdateUsers)("changes only the signed-in account's user", async () => {
    const member = await linkedMember("heidi@");
    const other = await tailnet.user("ivan@", { displayName: "Ivan" });

    const result = await update(member.cookie, {
      headscale_user_id: other.id,
      display_name: "  Heidi H  ",
      profile_pic_url: "https://example.com/heidi.png",
    });

    expect(statusOf(result)).toBe(200);
    expect(await app.call(loader, "/profile", { as: member.cookie })).toMatchObject({
      user: { displayName: "Heidi H", profilePicUrl: "https://example.com/heidi.png" },
    });
    expect((await app.api.users.list({ id: other.id }))[0].displayName).toBe("Ivan");
  });
});
