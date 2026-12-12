import { expect, test } from "vitest";

import { action } from "~/routes/auth/login/page";

import { createTestApp } from "../../support/app";

const HEADSCALE = { url: "http://127.0.0.1:1", apiKey: "unused" };

function ssoOnly(endpoints: boolean) {
  const idp = "http://127.0.0.1:1";
  return createTestApp({
    headscale: HEADSCALE,
    config: {
      server: { base_url: "http://headplane.test" },
      oidc: {
        issuer: idp,
        client_id: "headplane",
        client_secret: "unused",
        disable_api_key_login: true,
        // Set endpoints skip discovery, so SSO is ready without a provider.
        ...(endpoints && {
          authorization_endpoint: `${idp}/auth`,
          token_endpoint: `${idp}/token`,
          jwks_endpoint: `${idp}/keys`,
        }),
      },
    },
  });
}

test("an API key is refused when only SSO is allowed", async () => {
  await using app = await ssoOnly(true);

  expect(await app.call(action, "/login", { form: { api_key: "hskey-api-anything" } })).toEqual({
    success: false,
    message: "Signing in with an API key is turned off. Continue with SSO.",
  });
});

test("an API key is still checked while SSO is unreachable", async () => {
  await using app = await ssoOnly(false);

  // Gets as far as asking Headscale, which isn't running either.
  expect(await app.call(action, "/login", { form: { api_key: "hskey-api-anything" } })).toEqual({
    success: false,
    message: "Couldn't check the API key. See the server logs.",
  });
});
