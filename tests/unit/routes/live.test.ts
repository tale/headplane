import { expect, test } from "vitest";

import { loader as live } from "~/routes/util/live";

import { createTestApp, statusOf } from "../../support/app";

test("the live events stream answers 401 without a session", async () => {
  await using app = await createTestApp({
    headscale: { url: "http://127.0.0.1:1", apiKey: "unused" },
  });

  expect(statusOf(await app.call(live, "/events/live"))).toBe(401);
});
