import type { IncomingMessage, ServerResponse } from "node:http";

import { describe, expect, test } from "vitest";

import { alignOriginScheme, composeListener } from "../../../runtime/http";

function request(headers: Record<string, string>, encrypted = false) {
  return { headers, socket: encrypted ? { encrypted } : {} } as unknown as IncomingMessage;
}

async function dispatch(
  basename: string,
  opts: { method?: string; url?: string },
): Promise<{ status?: number; location?: string; fellThrough: boolean }> {
  let fellThrough = false;
  let status: number | undefined;
  let location: string | undefined;
  const req = {
    method: opts.method ?? "GET",
    url: opts.url ?? "/",
    headers: {},
    socket: {},
  } as unknown as IncomingMessage;
  const res = {
    headersSent: false,
    writeHead(code: number, headers?: Record<string, string>) {
      status = code;
      location = headers?.Location;
      res.headersSent = true;
    },
    end() {},
  };

  await composeListener({
    basename,
    requestListener: () => {
      fellThrough = true;
    },
  })(req, res as unknown as ServerResponse);

  return { status, location, fellThrough };
}

describe("alignOriginScheme", () => {
  test("rewrites https origin to http behind a TLS-terminating proxy", () => {
    const req = request({ host: "hp.example.com", origin: "https://hp.example.com" });
    alignOriginScheme(req);
    expect(req.headers.origin).toBe("http://hp.example.com");
  });

  test("rewrites http origin to https on a TLS socket", () => {
    const req = request(
      { host: "hp.example.com:3000", origin: "http://hp.example.com:3000" },
      true,
    );
    alignOriginScheme(req);
    expect(req.headers.origin).toBe("https://hp.example.com:3000");
  });

  test("matches hosts case-insensitively", () => {
    const req = request({ host: "HP.example.com", origin: "https://hp.example.com" });
    alignOriginScheme(req);
    expect(req.headers.origin).toBe("http://hp.example.com");
  });

  test("leaves cross-host origins alone", () => {
    const req = request({ host: "hp.example.com", origin: "https://evil.example.com" });
    alignOriginScheme(req);
    expect(req.headers.origin).toBe("https://evil.example.com");
  });

  test("leaves a different port alone", () => {
    const req = request({ host: "hp.example.com:3000", origin: "https://hp.example.com" });
    alignOriginScheme(req);
    expect(req.headers.origin).toBe("https://hp.example.com");
  });

  test("ignores missing, null, and invalid origins", () => {
    for (const origin of [undefined, "null", "not a url"]) {
      const headers: Record<string, string> = { host: "hp.example.com" };
      if (origin) headers.origin = origin;

      const req = request(headers);
      alignOriginScheme(req);
      expect(req.headers.origin).toBe(origin);
    }
  });
});

describe("composeListener", () => {
  test.each([
    { basename: "/admin", method: "GET", url: "/", location: "/admin/" },
    { basename: "/admin", method: "HEAD", url: "/", location: "/admin/" },
    { basename: "/tools/web", method: "GET", url: "/?s=1", location: "/tools/web/?s=1" },
  ])(
    "redirects $method $url for $basename to $location",
    async ({ basename, method, url, location }) => {
      const res = await dispatch(basename, { method, url });
      expect(res).toEqual({ status: 302, location, fellThrough: false });
    },
  );

  test("does not redirect POST /", async () => {
    const res = await dispatch("/admin", { method: "POST", url: "/" });
    expect(res.fellThrough).toBe(true);
    expect(res.status).toBeUndefined();
  });

  test("does not redirect / when basename is /", async () => {
    const res = await dispatch("/", { url: "/" });
    expect(res.fellThrough).toBe(true);
    expect(res.status).toBeUndefined();
  });

  test.each(["//evil.com", ""])("does not redirect %j", async (url) => {
    const res = await dispatch("/admin", { url });
    expect(res.fellThrough).toBe(true);
    expect(res.status).toBeUndefined();
  });
});
