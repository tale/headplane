import { describe, expect, test } from "vitest";

import { loader as live } from "~/routes/util/live";

import { createTestApp, statusOf } from "../../support/app";

const UNREACHABLE = { url: "http://127.0.0.1:1", apiKey: "unused" };

describe("live events stream", () => {
  test("a request without a session gets 401", async () => {
    await using app = await createTestApp({ headscale: UNREACHABLE });

    expect(statusOf(await app.call(live, "/events/live"))).toBe(401);
  });

  test("a request without the session cookie gets 401", async () => {
    await using app = await createTestApp({ headscale: UNREACHABLE });

    // The browser drops the session cookie once its max age passes, but a
    // cookie header can still arrive without it.
    const result = await app.call(live, "/events/live", {
      headers: { cookie: "theme=dark" },
    });
    expect(statusOf(result)).toBe(401);
  });

  test("a request with an expired session gets 401", async () => {
    await using app = await createTestApp({ headscale: UNREACHABLE });
    await app.signIn("owner");

    const userId = await app.ctx.auth.findOrCreateUser("test-expired", { name: "Expired" });
    const setCookie = await app.ctx.auth.createOidcSession(
      userId,
      { name: "Expired" },
      { maxAge: -1 },
    );

    const result = await app.call(live, "/events/live", { as: setCookie.split(";")[0] });
    expect(statusOf(result)).toBe(401);
  });

  test("a signed-in request still opens the stream", async () => {
    await using app = await createTestApp({ headscale: UNREACHABLE });
    const owner = await app.signIn("owner");

    const response = (await app.call(live, "/events/live", { as: owner.cookie })) as Response;
    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toBe("text/event-stream");

    const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
    expect((await reader.read()).value).toContain("event: hello");
    await reader.cancel();
  });
});
