import { expect, test } from "vitest";

import { loader } from "~/routes/util/live";
import { requestApiContext } from "~/server/context";

test("the live events stream answers 401 without a session", async () => {
  const context = {
    get: (key: unknown) =>
      key === requestApiContext
        ? () => Promise.reject(new Error("No session cookie found"))
        : undefined,
  };

  await expect(
    loader({ request: new Request("http://localhost/events/live"), context } as any),
  ).rejects.toMatchObject({ init: { status: 401 } });
});
