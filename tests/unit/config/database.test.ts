import { dump } from "js-yaml";
import { describe, expect, test } from "vitest";

import { loadConfig } from "~/server/config/load";
import { type DatabaseConfig, resolveDatabaseConfig } from "~/server/db/client.server";

import { tempFile } from "../../support/temp";

function expectSqlite(config: DatabaseConfig): Extract<DatabaseConfig, { type: "sqlite" }> {
  if (config.type !== "sqlite") {
    throw new Error(`expected a sqlite target, got ${config.type}`);
  }
  return config;
}

function writeConfig(server: Record<string, unknown>) {
  return tempFile(
    "config.yaml",
    dump({
      server: {
        host: "0.0.0.0",
        port: 3000,
        cookie_secret: "abcdefghijklmnopqrstuvwxyz123456",
        cookie_secure: false,
        ...server,
      },
      headscale: { url: "http://localhost:8080" },
    }),
  );
}

describe("server.database configuration", () => {
  test("loadConfig_withoutDatabaseBlock_keepsHistoricalLocation", async () => {
    const config = await loadConfig(await writeConfig({ data_path: "/var/lib/headplane/" }));

    // An existing install must keep using the database it already has.
    expect(resolveDatabaseConfig(config.server)).toEqual({
      type: "sqlite",
      path: "/var/lib/headplane/hp_persist.db",
    });
  });

  test("loadConfig_withDatabasePath_overridesTheDefaultLocation", async () => {
    const config = await loadConfig(
      await writeConfig({
        data_path: "/var/lib/headplane/",
        database: { type: "sqlite", path: "/srv/state/headplane.db" },
      }),
    );

    expect(resolveDatabaseConfig(config.server)).toEqual({
      type: "sqlite",
      path: "/srv/state/headplane.db",
    });
  });

  test("loadConfig_withDatabaseBlockButNoPath_fallsBackToDataPath", async () => {
    const config = await loadConfig(
      await writeConfig({ data_path: "/var/lib/headplane/", database: { type: "sqlite" } }),
    );

    expect(expectSqlite(resolveDatabaseConfig(config.server)).path).toBe(
      "/var/lib/headplane/hp_persist.db",
    );
  });

  test("loadConfig_withDatabaseBlockOmittingType_defaultsToSqlite", async () => {
    const config = await loadConfig(
      await writeConfig({ database: { path: "/srv/state/headplane.db" } }),
    );

    expect(config.server.database?.type).toBe("sqlite");
  });

  test("loadConfig_withUnknownDatabaseType_rejects", async () => {
    await expect(
      loadConfig(await writeConfig({ database: { type: "mongodb" } })),
    ).rejects.toThrow();
  });

  test("loadConfig_withMixedCaseDatabasePath_preservesIt", async () => {
    // `string.lower` rewrites the value it validates, which would silently
    // point at a different directory on a case-sensitive filesystem. This
    // field must not use it.
    const config = await loadConfig(
      await writeConfig({ database: { path: "/srv/State/Headplane.db" } }),
    );

    expect(expectSqlite(resolveDatabaseConfig(config.server)).path).toBe("/srv/State/Headplane.db");
  });
});
