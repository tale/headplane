import { data } from "react-router";
import * as v from "valibot";

import { isDataWithApiError } from "~/server/headscale/api/error-client";
import { ActionError, createAction, requireSameOrigin } from "~/server/web/actions";
import { allows, type Permission } from "~/server/web/scopes";
import { list, ok } from "~/utils/form";

import { machineName } from "../machines/schemas";
import { expiryDays, switchValue } from "../settings/auth-keys/actions";
import { ownsPersonalDevice, personalAccess } from "./access";

const nodeId = v.pipe(v.string(), v.regex(/^\d+$/));

const ownerFields = {
  user_id: v.optional(v.string()),
  tags: list(),
};

export const personalAction = createAction({
  async setup(args) {
    requireSameOrigin(args);
    const { principal, api, user, grants } = await personalAccess(args);
    if (!user) {
      throw new ActionError(
        "Connect your first device with SSO to link your Headscale account.",
        403,
      );
    }
    const userId = user.id;

    function requireKeyOwner(
      input: { user_id?: string; tags: string[] },
      action: "keys.create" | "keys.expire",
    ) {
      const target = input.user_id ?? userId;
      if (
        !/^\d+$/.test(target) ||
        input.tags.length ||
        !allows(grants, action, target === userId)
      ) {
        throw new ActionError("You cannot manage keys for this account.", 403);
      }
      return target;
    }
    async function requireDevice(id: string, action: Permission) {
      if (!grants[action]) throw new ActionError("You cannot perform this action.", 403);
      const node = await api.nodes.get(id).catch((error: unknown) => {
        if (isDataWithApiError(error) && error.data.statusCode === 404) {
          throw new ActionError("Device not found.", 404);
        }
        throw error;
      });
      if (!allows(grants, action, ownsPersonalDevice(node, userId))) {
        throw new ActionError("Device not found.", 404);
      }
      return node;
    }

    return { principal, api, requireKeyOwner, requireDevice };
  },
  intents: {
    rename: {
      fields: { node_id: nodeId, name: machineName },
      async handler(input, { api, requireDevice }) {
        await api.nodes.rename(
          (await requireDevice(input.node_id, "devices.rename")).id,
          input.name,
        );
        return ok("Device renamed");
      },
    },
    expire_device: {
      fields: { node_id: nodeId },
      async handler(input, { api, requireDevice }) {
        await api.nodes.expire((await requireDevice(input.node_id, "devices.expire")).id);
        return ok("Device expired");
      },
    },
    delete: {
      fields: { node_id: nodeId },
      async handler(input, { api, requireDevice }) {
        await api.nodes.delete((await requireDevice(input.node_id, "devices.delete")).id);
        return ok("Device removed");
      },
    },
    update_tags: {
      fields: { node_id: nodeId, tags: list() },
      async handler(input, { api, requireDevice }) {
        const node = await requireDevice(input.node_id, "devices.tags");
        await api.nodes.setTags(node.id, input.tags);
        return ok("Tags updated");
      },
    },
    update_routes: {
      fields: { node_id: nodeId, routes: list(), enabled: v.picklist(["true", "false"]) },
      async handler(input, { api, requireDevice }) {
        const node = await requireDevice(input.node_id, "devices.routes");
        if (
          input.enabled === "true" &&
          input.routes.some((route) => !node.availableRoutes.includes(route))
        )
          throw new ActionError("Only advertised routes can be approved.");
        const approved =
          input.enabled === "true"
            ? [...new Set([...node.approvedRoutes, ...input.routes])]
            : node.approvedRoutes.filter((route) => !input.routes.includes(route));
        await api.nodes.approveRoutes(node.id, approved);
        return ok("Routes updated");
      },
    },
    create: {
      fields: { ...ownerFields, expiry: expiryDays, reusable: switchValue, ephemeral: switchValue },
      async handler(input, { api, requireKeyOwner }) {
        const userId = requireKeyOwner(input, "keys.create");
        const expiration = new Date();
        expiration.setDate(expiration.getDate() + input.expiry);

        const key = await api.preAuthKeys.create({
          user: userId,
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
      async handler(input, { api, requireKeyOwner }) {
        const keys = await api.preAuthKeys.listForUser(requireKeyOwner(input, "keys.expire"));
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
