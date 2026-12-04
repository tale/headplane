import { afterAll, beforeAll, expect, test } from "vitest";

import { loader } from "~/layout/app";

import { createTailnet, type Tailnet } from "../../harness/tailnet";
import type { TestApp } from "../../support/app";

const PICTURE = "https://example.com/alice.png";

let tailnet: Tailnet;
let app: TestApp;

beforeAll(async () => {
  tailnet = await createTailnet();
  app = await tailnet.headplane();
});

afterAll(async () => {
  await tailnet?.dispose();
});

async function pictureFor(cookie: string) {
  const data = (await app.call(loader, "/machines", { as: cookie })) as Exclude<
    Awaited<ReturnType<typeof loader>>,
    Response
  >;

  return (data.user as { picture?: string }).picture;
}

// An auth proxy may send nothing but a username.
test("a sign-in without a picture shows the linked Headscale user's", async () => {
  const alice = await tailnet.user("alice@", { pictureUrl: PICTURE });
  const { userId, cookie } = await app.signIn("owner");
  expect(await pictureFor(cookie)).toBeUndefined();

  await app.ctx.auth.linkHeadscaleUser(userId, alice.id);
  expect(await pictureFor(cookie)).toBe(PICTURE);
});
