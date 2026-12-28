import { describe, expect, test } from "vitest";

import type { Principal } from "~/server/web/auth";
import type { Machine } from "~/types";

import { createTestAuth } from "./create-auth";

function principal(role: "user" | "viewer" | "member", headscaleUserId?: string): Principal {
  return {
    kind: "oidc",
    sessionId: "s",
    user: { id: "u1", subject: "sub1", role, headscaleUserId },
    profile: { name: "Test" },
  };
}

function node(id: string, userId: string, tags: string[] = []): Machine {
  return {
    id,
    machineKey: "",
    nodeKey: "",
    discoKey: "",
    ipAddresses: [],
    name: id,
    lastSeen: "",
    expiry: null,
    createdAt: "",
    registerMethod: "REGISTER_METHOD_OIDC",
    tags,
    givenName: id,
    online: true,
    approvedRoutes: [],
    availableRoutes: [],
    subnetRoutes: [],
    user: { id: userId, name: userId, createdAt: "" },
  };
}

const nodes = [
  node("mine", "hs-1"),
  node("theirs", "hs-2"),
  node("tagged", "hs-1", ["tag:server"]),
];

describe("visibleNodes", () => {
  const { auth } = createTestAuth();

  test("a user sees only its own untagged machines", () => {
    expect(auth.visibleNodes(principal("user", "hs-1"), nodes).map((n) => n.id)).toEqual(["mine"]);
  });

  test("a user not linked to a headscale user sees none", () => {
    expect(auth.visibleNodes(principal("user"), nodes)).toEqual([]);
  });

  test("a role that reads machines sees all of them", () => {
    expect(auth.visibleNodes(principal("viewer", "hs-1"), nodes)).toHaveLength(3);
  });

  test("a member sees none", () => {
    expect(auth.visibleNodes(principal("member", "hs-1"), nodes)).toEqual([]);
  });

  test("an API key sees all of them", () => {
    const apiKey: Principal = { kind: "api_key", sessionId: "s", apiKey: "k", displayName: "k" };
    expect(auth.visibleNodes(apiKey, nodes)).toHaveLength(3);
  });
});
