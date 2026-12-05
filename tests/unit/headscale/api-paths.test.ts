import { describe, expect, test } from "vitest";

import { capabilitiesFor } from "~/server/headscale/api/capabilities";
import { makeAuthApi } from "~/server/headscale/api/resources/auth";
import { makeNodeApi } from "~/server/headscale/api/resources/nodes";
import { makeUserApi } from "~/server/headscale/api/resources/users";
import { parseServerVersion } from "~/server/headscale/api/server-version";
import type { Transport, TransportRequest } from "~/server/headscale/api/transport";

function createTransportRecorder() {
  const calls: TransportRequest[] = [];
  const transport: Transport = {
    async request<T>(opts: TransportRequest): Promise<T> {
      calls.push(opts);
      return undefined as T;
    },
    async getPublic<T>(): Promise<T> {
      throw new Error("getPublic should not be called");
    },
    async health() {
      throw new Error("health should not be called");
    },
    async dispose() {},
  };
  return { calls, transport };
}

const capabilities = capabilitiesFor(parseServerVersion("0.28.0"));

describe("Headscale API path encoding", () => {
  test("encodes node rename names as a single URL segment", async () => {
    const { calls, transport } = createTransportRecorder();

    await makeNodeApi(transport, capabilities, "api-key").rename("2", "../../1/expire");

    expect(calls).toEqual([
      {
        method: "POST",
        path: "v1/node/2/rename/..%2F..%2F1%2Fexpire",
        apiKey: "api-key",
      },
    ]);
  });

  test("encodes user rename names as a single URL segment", async () => {
    const { calls, transport } = createTransportRecorder();

    await makeUserApi(transport, capabilities, "api-key").rename(
      "3",
      "../../../user/4/rename/pwned-user@",
    );

    expect(calls).toEqual([
      {
        method: "POST",
        path: "v1/user/3/rename/..%2F..%2F..%2Fuser%2F4%2Frename%2Fpwned-user%40",
        apiKey: "api-key",
      },
    ]);
  });
});

describe("Headscale authentication requests", () => {
  test("approves and rejects a request by its ID", async () => {
    const { calls, transport } = createTransportRecorder();
    const auth = makeAuthApi(transport, capabilitiesFor(parseServerVersion("0.29.0")), "api-key");

    await auth.approve("hskey-authreq-ABCDEFGHIJKLMNOPQRSTUVWX");
    await auth.reject("hskey-authreq-ABCDEFGHIJKLMNOPQRSTUVWX");

    expect(calls).toEqual([
      {
        method: "POST",
        path: "v1/auth/approve",
        apiKey: "api-key",
        body: { authId: "hskey-authreq-ABCDEFGHIJKLMNOPQRSTUVWX" },
      },
      {
        method: "POST",
        path: "v1/auth/reject",
        apiKey: "api-key",
        body: { authId: "hskey-authreq-ABCDEFGHIJKLMNOPQRSTUVWX" },
      },
    ]);
  });

  test("can be decided from Headscale 0.29.0 on", () => {
    expect(capabilitiesFor(parseServerVersion("0.28.0")).authRequestsCanBeDecided).toBe(false);
    expect(capabilitiesFor(parseServerVersion("0.29.0")).authRequestsCanBeDecided).toBe(true);
  });
});
