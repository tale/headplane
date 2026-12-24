import { data } from "react-router";
import * as v from "valibot";

import { appConfigContext } from "~/server/context";
import { ActionError, createAction } from "~/server/web/actions";
import { list, ok } from "~/utils/form";

import { expiryDays, switchValue } from "../settings/auth-keys/actions";
import { personalAccess } from "./access";

const ownerFields = {
  user_id: v.optional(v.string()),
  tags: list(),
};

function requirePersonalKeyRequest(input: { user_id?: string; tags: string[] }, userId: string) {
  if ((input.user_id !== undefined && input.user_id !== userId) || input.tags.length > 0) {
    throw new ActionError("Only your own untagged auth keys can be managed here.", 403);
  }
}

export const personalAction = createAction({
  async setup(args) {
    const origin = args.request.headers.get("Origin");
    const baseUrl = args.context.get(appConfigContext).server.base_url;
    const requestOrigin = new URL(args.request.url).origin;
    const canonicalOrigin = baseUrl ? new URL(baseUrl).origin : requestOrigin;
    const fetchSite = args.request.headers.get("Sec-Fetch-Site");
    // The HTTP runtime aligns Origin to the listener scheme after proxy TLS termination.
    // Fetch Metadata preserves the browser’s original site relationship.
    if (
      (fetchSite !== null && fetchSite !== "same-origin") ||
      (origin !== null && origin !== requestOrigin && origin !== canonicalOrigin)
    ) {
      throw new ActionError("Invalid request origin.", 403);
    }
    const { principal, api, user } = await personalAccess(args);
    if (!user) {
      throw new ActionError(
        "Connect your first device with SSO to link your Headscale account.",
        403,
      );
    }
    return { principal, api, user };
  },
  intents: {
    create: {
      fields: { ...ownerFields, expiry: expiryDays, reusable: switchValue, ephemeral: switchValue },
      async handler(input, { api, user }) {
        requirePersonalKeyRequest(input, user.id);
        const expiration = new Date();
        expiration.setDate(expiration.getDate() + input.expiry);

        const key = await api.preAuthKeys.create({
          user: user.id,
          aclTags: null,
          ephemeral: input.ephemeral,
          reusable: input.reusable,
          expiration,
        });
        return data(ok("Auth key created", { key: key.key }), {
          headers: { "Cache-Control": "private, no-store" },
        });
      },
    },
    expire: {
      fields: { ...ownerFields, key_id: v.pipe(v.string(), v.minLength(1)) },
      async handler(input, { api, user }) {
        requirePersonalKeyRequest(input, user.id);
        const keys = await api.preAuthKeys.listForUser(user.id);
        const key = keys.find((key) => key.id === input.key_id && !key.aclTags?.length);
        if (!key) {
          throw new ActionError("Auth key not found.", 404);
        }

        await api.preAuthKeys.expire(key);
        return ok("Auth key expired");
      },
    },
  },
});
