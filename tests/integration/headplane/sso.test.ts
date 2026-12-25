import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { action as logout } from "~/routes/auth/logout";
import { loader as oidcCallback } from "~/routes/auth/oidc-callback";
import { loader as oidcStart } from "~/routes/auth/oidc-start";
import { loader as home } from "~/routes/home";
import { loader as machine } from "~/routes/machines/machine";
import { loader as machines } from "~/routes/machines/overview";
import { action as personalAction, loader as personal } from "~/routes/personal/page";
import { action as authKeysAction, loader as authKeys } from "~/routes/settings/auth-keys/overview";
import { loader as ssh } from "~/routes/ssh/page";
import { loader as users } from "~/routes/users/overview";
import { action as rolesAction, loader as roles } from "~/routes/users/roles";
import { userAction } from "~/routes/users/user-actions";
import { loader as live } from "~/routes/util/live";
import { isUserPrincipal } from "~/server/web/auth";

import { HEADPLANE_URL, HEADSCALE_OIDC, startTailnetDex } from "../../harness/dex";
import { createTailnet, type Tailnet } from "../../harness/tailnet";
import { testedVersions } from "../../harness/versions";
import { waitFor } from "../../harness/wait";
import { statusOf, type TestApp } from "../../support/app";

describe.for(testedVersions())("single sign-on with Headscale %s", (version) => {
  let tailnet: Tailnet;
  let dex: Awaited<ReturnType<typeof startTailnetDex>>;
  let app: TestApp;
  let owner: string;

  beforeAll(async () => {
    tailnet = await createTailnet({ version, headscaleConfig: HEADSCALE_OIDC });
    dex = await startTailnetDex(tailnet);
    app = await headplane();
    owner = (await app.signIn("owner")).cookie;
  });

  afterAll(async () => {
    await dex?.stop();
    await tailnet?.dispose();
  });

  function headplane(oidc: Record<string, unknown> = {}) {
    return tailnet.headplane({
      config: {
        server: { base_url: HEADPLANE_URL },
        oidc: { ...dex.headplaneOidc, ...oidc },
      },
    });
  }

  // Signs in to Headplane through Dex, like a browser would.
  async function signIn(email: string, on = app) {
    const start = (await on.call(oidcStart, "/oidc/start")) as Response;
    const state = start.headers.get("Set-Cookie")!.split(";")[0];
    const back = await dex.signIn(start.headers.get("Location")!, email);
    const callback = new URL(back.location!);

    const result = (await on.call(oidcCallback, "/oidc/callback", {
      as: state,
      search: callback.search,
    })) as Response;

    const session = result.headers.getSetCookie().at(-1)!.split(";")[0];
    const principal = await on.ctx.auth.require(on.request("/", { as: session }));
    if (!isUserPrincipal(principal)) throw new Error("Expected a user session");

    return { location: result.headers.get("Location"), cookie: session, principal };
  }

  // Registers a device through Headscale's own sign-in, creating its user.
  async function registerDevice(name: string, email: string) {
    const pending = await tailnet.pendingNode({ name });
    await dex.signIn(pending.registerUrl, email);
    return (await (await pending.joined()).machine()).user!;
  }

  test("signing in links the account to the Headscale user from the same sign-in", async () => {
    const user = await registerDevice("alice-laptop", "alice@allowed.test");
    expect(user.provider).toBe("oidc");

    const session = await signIn("alice@allowed.test");
    expect(session.location).toBe("/");
    expect(session.principal.user.headscaleUserId).toBe(user.id);
  });

  test("an account is linked once its first device signs in to Headscale", async () => {
    const session = await signIn("mallory@other.test");
    expect(session.location).toBe("/link");
    expect(session.principal.user.headscaleUserId).toBeFalsy();
    expect(await app.call(home, "/", { as: session.cookie })).toMatchObject({ isLinked: false });

    const user = await registerDevice("mallory-phone", "mallory@other.test");

    // The users list is cached for a few seconds, like for a reloading page.
    await waitFor("the account to link", async () => {
      expect(statusOf(await app.call(home, "/", { as: session.cookie }))).toBe(302);
    });
    expect(await app.call(home, "/", { as: session.cookie })).toMatchObject({
      isLinked: true,
      linkedName: user.name,
    });
  });

  test("a user Headscale manages through SSO can't be renamed", async () => {
    const user = await registerDevice("alice-desktop", "alice@allowed.test");
    const result = await app.call(userAction, "/users", {
      as: owner,
      form: { intent: "rename", headscale_user_id: user.id, name: "renamed" },
    });

    expect(statusOf(result)).toBe(403);
    expect(result).toMatchObject({
      data: { errors: { form: "Users managed by OIDC can't be renamed." } },
    });
    expect((await tailnet.api.users.list({ id: user.id }))[0].name).toBe(user.name);
  });

  test("personal self-service scopes devices and keys to each SSO account", async () => {
    const publicUrl = "https://vpn.example.test:8443";
    const selfService = await tailnet.headplane({
      config: {
        server: { base_url: HEADPLANE_URL },
        headscale: { public_url: publicUrl },
        oidc: { ...dex.headplaneOidc, default_role: "personal" },
      },
    });
    const selfServiceOwner = await selfService.signIn("owner");

    const alice = await signIn("alice@allowed.test", selfService);
    const eve = await signIn("eve@other.test", selfService);
    expect(alice.location).toBe("/personal");
    expect(eve.location).toBe("/personal");
    expect(alice.principal.user.role).toBe("personal");
    expect(eve.principal.user.role).toBe("personal");
    expect(await selfService.call(personal, "/personal", { as: eve.cookie })).toMatchObject({
      data: { linked: false },
    });
    expect(
      statusOf(
        await selfService.call(personalAction, "/personal", {
          as: eve.cookie,
          form: { intent: "create", expiry: "1" },
        }),
      ),
    ).toBe(403);

    const aliceUser = await registerDevice("alice-personal", "alice@allowed.test");
    const eveUser = await registerDevice("eve-personal", "eve@other.test");

    const auth = selfService.ctx.auth;
    const aliceId = alice.principal.user.id;
    const loadAlice = () => selfService.call(personal, "/personal", { as: alice.cookie });
    await auth.unlinkHeadscaleUser(aliceId);
    expect(await auth.linkHeadscaleUser(selfServiceOwner.userId, aliceUser.id)).toBe(true);
    expect(await loadAlice()).toMatchObject({ data: { linked: false } });
    await auth.unlinkHeadscaleUser(selfServiceOwner.userId);
    for (const staleId of [eveUser.id, "999999"]) {
      expect(await auth.linkHeadscaleUser(aliceId, staleId)).toBe(true);
      expect(await loadAlice()).toMatchObject({ data: { linked: true, userId: aliceUser.id } });
      expect((await auth.listUsers()).find((user) => user.id === aliceId)?.headscale_user_id).toBe(
        aliceUser.id,
      );
    }

    const testAccounts = [
      { session: alice, user: aliceUser, email: "alice@allowed.test", device: "alice-personal" },
      { session: eve, user: eveUser, email: "eve@other.test", device: "eve-personal" },
    ];

    const [eveDevice] = (await tailnet.api.nodes.list()).filter(
      (node) => node.user?.id === eveUser.id,
    );
    const listenerOrigin = "http://listener.test";
    async function submit(as: string, form: Record<string, string>, origin = HEADPLANE_URL) {
      return selfService.call(personalAction, "/personal", {
        as,
        form,
        requestOrigin: listenerOrigin,
        headers: { Origin: origin, "Sec-Fetch-Site": "same-origin" },
      });
    }

    const crossOrigin = await selfService.call(personalAction, "/personal", {
      as: alice.cookie,
      form: { intent: "create", expiry: "1" },
      headers: { Origin: "https://other.test" },
    });
    expect(statusOf(crossOrigin)).toBe(403);

    const crossScheme = await selfService.call(personalAction, "/personal", {
      as: alice.cookie,
      form: { intent: "create", expiry: "1" },
      requestOrigin: listenerOrigin,
      headers: { Origin: listenerOrigin, "Sec-Fetch-Site": "cross-site" },
    });
    expect(statusOf(crossScheme)).toBe(403);

    const created = await Promise.all(
      testAccounts.map(async ({ session, user }, index) => {
        const result = await submit(
          session.cookie,
          {
            intent: "create",
            expiry: "1",
            reusable: "on",
          },
          index === 0 ? listenerOrigin : HEADPLANE_URL,
        );
        expect(statusOf(result)).toBe(200);
        expect(result).toMatchObject({
          data: { ok: true, data: { key: expect.stringMatching(/\S/) } },
        });
        const keys = await tailnet.api.preAuthKeys.listForUser(user.id);
        expect(keys).toHaveLength(1);
        expect(keys[0].user?.id).toBe(user.id);
        // Headscale masks the secret on list, even for an administrator.
        return {
          id: keys[0].id,
          secret: (result as { data: { data: { key: string } } }).data.data.key,
        };
      }),
    );

    for (const [index, { session, user, email, device }] of testAccounts.entries()) {
      const as = session.cookie;
      const other = testAccounts[1 - index];
      const otherKey = created[1 - index];
      const result = await selfService.call(personal, "/personal", {
        as,
        search: `?user_id=${other.user.id}`,
      });
      expect(result).toMatchObject({
        data: {
          account: { email },
          linked: true,
          server: publicUrl,
          devices: expect.arrayContaining([expect.objectContaining({ givenName: device })]),
          keys: [expect.objectContaining({ id: created[index].id })],
        },
      });
      expect(JSON.stringify(result)).not.toContain(other.device);
      expect(JSON.stringify(result)).not.toContain(other.email);
      expect(JSON.stringify(result)).not.toContain(created[index].secret);

      for (const [fn, path] of [
        [machines, "/machines"],
        [users, "/users"],
        [machine, `/machines/${eveDevice.id}`],
        [authKeys, "/settings/auth-keys"],
        [live, "/events/live"],
        [ssh, `/ssh/${eveDevice.id}`],
      ] as const) {
        expect(
          statusOf(await selfService.call(fn, path, { as, params: { id: eveDevice.id } })),
          path,
        ).toBe(403);
      }
      expect(
        statusOf(
          await selfService.call(authKeysAction, "/settings/auth-keys", {
            as,
            form: { intent: "create", expiry: "1", user_id: user.id },
          }),
        ),
      ).toBe(403);
      expect(
        statusOf(await submit(as, { intent: "create", expiry: "1", user_id: other.user.id })),
      ).toBe(403);
      expect(statusOf(await submit(as, { intent: "create", expiry: "1", tags: "tag:admin" }))).toBe(
        403,
      );
      expect(statusOf(await submit(as, { intent: "expire", key_id: otherKey.id }))).toBe(404);
    }

    for (const [index, { session, user }] of testAccounts.entries()) {
      expect(
        statusOf(await submit(session.cookie, { intent: "expire", key_id: created[index].id })),
      ).toBe(200);
      const [key] = await tailnet.api.preAuthKeys.listForUser(user.id);
      expect(Date.parse(key.expiration)).toBeLessThanOrEqual(Date.now());
    }

    const permanent = await tailnet.api.preAuthKeys.create({
      user: aliceUser.id,
      expiration: null,
      aclTags: null,
      reusable: true,
      ephemeral: false,
    });
    expect(await loadAlice()).toMatchObject({
      data: {
        keys: expect.arrayContaining([
          expect.objectContaining({ id: permanent.id, expired: false, canExpire: true }),
        ]),
      },
    });
    const revoke = { intent: "expire", key_id: permanent.id };
    expect(statusOf(await submit(eve.cookie, revoke))).toBe(404);
    expect(statusOf(await submit(alice.cookie, revoke))).toBe(200);
    expect(await loadAlice()).toMatchObject({
      data: {
        keys: expect.arrayContaining([
          expect.objectContaining({ id: permanent.id, expired: true }),
        ]),
      },
    });

    const ownDevice = (await tailnet.api.nodes.list()).find(
      (node) => node.user?.id === aliceUser.id && node.givenName === "alice-personal",
    )!;
    const rename = { intent: "rename", node_id: ownDevice.id, name: "alice-renamed" };
    expect(statusOf(await submit(eve.cookie, rename))).toBe(404);
    expect(statusOf(await submit(alice.cookie, rename))).toBe(200);

    const editRole = (form: Record<string, string | string[]>, as = selfServiceOwner.cookie) =>
      selfService.call(rolesAction, "/users/roles", { as, form });
    const roleForm = { intent: "create", name: "Enrollment", permissions: "keys.create:own" };
    expect(statusOf(await editRole(roleForm, eve.cookie))).toBe(403);
    expect(statusOf(await editRole(roleForm))).toBe(200);
    const {
      roles: [role],
    } = (await selfService.call(roles, "/users/roles", {
      as: selfServiceOwner.cookie,
    })) as { roles: { id: string }[] };

    const assign = (roleId: string) =>
      selfService.call(userAction, "/users", {
        as: selfServiceOwner.cookie,
        form: { intent: "reassign", headplane_user_id: alice.principal.user.id, role: roleId },
      });
    expect(statusOf(await assign(role.id))).toBe(200);
    expect(statusOf(await editRole({ intent: "delete", role_id: role.id }))).toBe(409);

    const limited = await selfService.call(personal, "/personal", { as: alice.cookie });
    expect(limited).toMatchObject({
      data: { account: undefined, devices: [], keys: [], permissions: { createKeys: true } },
    });
    expect(statusOf(await submit(alice.cookie, rename))).toBe(403);
    expect(statusOf(await submit(alice.cookie, { intent: "create", expiry: "1" }))).toBe(200);
    expect(statusOf(await selfService.call(users, "/users", { as: alice.cookie }))).toBe(403);
    expect(statusOf(await selfService.call(machines, "/machines", { as: alice.cookie }))).toBe(403);

    expect(
      statusOf(
        await editRole({
          intent: "update",
          role_id: role.id,
          name: "Personal devices",
          permissions: [
            "devices.read:all",
            "devices.rename:own",
            "devices.expire:own",
            "devices.delete:own",
          ],
        }),
      ),
    ).toBe(200);
    const mixed = await selfService.call(personal, "/personal", { as: alice.cookie });
    expect(mixed).toMatchObject({
      data: {
        directory: [],
        keys: [],
        devices: expect.arrayContaining([
          expect.objectContaining({
            id: eveDevice.id,
            rename: false,
            expire: false,
            remove: false,
          }),
          expect.objectContaining({ id: ownDevice.id, rename: true }),
        ]),
      },
    });
    expect(statusOf(await submit(alice.cookie, { ...rename, node_id: eveDevice.id }))).toBe(404);
    expect(statusOf(await submit(alice.cookie, { ...rename, name: "alice-self-service" }))).toBe(
      200,
    );
    expect(statusOf(await submit(alice.cookie, { intent: "create", expiry: "1" }))).toBe(403);
    for (const intent of ["expire_device", "delete"]) {
      expect(statusOf(await submit(alice.cookie, { intent, node_id: eveDevice.id }))).toBe(404);
      expect(statusOf(await submit(alice.cookie, { intent, node_id: ownDevice.id }))).toBe(200);
    }
    expect(statusOf(await assign("personal"))).toBe(200);
    expect(statusOf(await editRole({ intent: "delete", role_id: role.id }))).toBe(200);
  });

  test("signing out ends the session here and at the provider when asked to", async () => {
    const endSession = `${HEADPLANE_URL}/provider-logout`;
    const withEndSession = await headplane({
      use_end_session: true,
      end_session_endpoint: endSession,
    });

    const { cookie, principal } = await signIn("alice@allowed.test", withEndSession);
    const result = (await withEndSession.call(logout, "/logout", {
      as: cookie,
      form: {},
    })) as Response;

    const location = new URL(result.headers.get("Location")!);
    expect(location.href.startsWith(endSession)).toBe(true);
    const hint = location.searchParams.get("id_token_hint")!;
    const claims = JSON.parse(Buffer.from(hint.split(".")[1], "base64url").toString());
    expect(claims).toMatchObject({ sub: principal.user.subject, aud: "headplane" });

    await expect(
      withEndSession.ctx.auth.require(withEndSession.request("/", { as: cookie })),
    ).rejects.toThrow();
  });
});
