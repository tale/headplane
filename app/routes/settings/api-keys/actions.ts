import * as v from "valibot";

import { headscaleApiKeyContext, requestApiContext } from "~/server/context";
import type { HeadscaleClient } from "~/server/headscale/api";
import { ActionError, createAction } from "~/server/web/actions";
import type { Principal } from "~/server/web/auth";
import { Capabilities } from "~/server/web/roles";
import { apiKeyMatchesPrefix } from "~/utils/api-key";
import { ok } from "~/utils/form";

// The form submits the raw value of the number input, so anything that isn't
// a plain integer (locale grouping, unit suffixes) is malformed.
const expiryDays = v.pipe(
  v.string(),
  v.trim(),
  v.regex(/^\d+$/, "Enter a whole number of days."),
  v.transform(Number),
  v.minValue(1, "Enter at least 1 day."),
  v.maxValue(365_000, "Enter at most 365,000 days."),
);

const prefix = v.pipe(v.string(), v.trim(), v.minLength(1));

// Resolves the listed key the submitted prefix names and refuses to touch the
// two keys Headplane depends on: the one it's configured with and the one the
// caller signed in with. Expiring either would lock everyone out of Headscale.
async function findProtectedKey(
  api: Pick<HeadscaleClient, "apiKeys">,
  prefix: string,
  principal: Principal,
  serverApiKey: string | undefined,
  verb: "expired" | "deleted",
) {
  const keys = await api.apiKeys.list();
  const key = keys.find((k) => k.prefix === prefix);
  if (!key) {
    throw new ActionError("This API key no longer exists.", 404);
  }

  if (serverApiKey && apiKeyMatchesPrefix(serverApiKey, key.prefix)) {
    throw new ActionError(`This is Headplane's configured API key and can't be ${verb} here.`, 409);
  }

  if (principal.kind === "api_key" && apiKeyMatchesPrefix(principal.apiKey, key.prefix)) {
    throw new ActionError(`You're signed in with this API key, so it can't be ${verb} here.`, 409);
  }

  return key;
}

export const apiKeysAction = createAction({
  capability: Capabilities.owner,
  async setup({ request, context }) {
    const { principal, api } = await context.get(requestApiContext)(request);
    return { principal, api, serverApiKey: context.get(headscaleApiKeyContext) };
  },
  intents: {
    create: {
      fields: { expiry: expiryDays },
      async handler(input, { api }) {
        const expiration = new Date();
        expiration.setDate(expiration.getDate() + input.expiry);

        const key = await api.apiKeys.create(expiration);
        return ok(undefined, { key });
      },
    },
    expire: {
      fields: { prefix },
      async handler(input, { api, principal, serverApiKey }) {
        const key = await findProtectedKey(api, input.prefix, principal, serverApiKey, "expired");
        await api.apiKeys.expire(key.prefix);
        return ok("API key expired");
      },
    },
    delete: {
      fields: { prefix },
      async handler(input, { api, principal, serverApiKey }) {
        const key = await findProtectedKey(api, input.prefix, principal, serverApiKey, "deleted");
        await api.apiKeys.delete(key.prefix);
        return ok("API key deleted");
      },
    },
  },
});
