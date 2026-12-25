import { and, eq, ne, notExists } from "drizzle-orm";
import { ulid } from "ulidx";
import * as v from "valibot";

import { authContext, dbContext } from "~/server/context";
import { customRoles, users } from "~/server/db/schema";
import { ActionError, createAction, requireSameOrigin } from "~/server/web/actions";
import { delegationLimit, isPersonalPrincipal } from "~/server/web/auth";
import { Capabilities, Roles } from "~/server/web/roles";
import { covers, parseGrants } from "~/server/web/scopes";
import { list, ok } from "~/utils/form";

const roleFields = {
  name: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(60)),
  permissions: list(),
};
const roleId = v.pipe(v.string(), v.regex(/^custom:[0-9A-Z]{26}$/));

export const rolesAction = createAction({
  capability: Capabilities.manage_roles,
  async setup(args) {
    requireSameOrigin(args);
    const principal = await args.context.get(authContext).require(args.request);
    const db = args.context.get(dbContext);
    const limit = delegationLimit(principal);
    function validate(input: { name: string; permissions: string[] }) {
      if (Object.hasOwn(Roles, input.name.toLowerCase().replaceAll(" ", "_")))
        throw new ActionError("Choose a name different from a built-in role.");
      const grants = parseGrants(input.permissions);
      if (!grants)
        throw new ActionError("Choose valid permissions and their required read scopes.");
      if (limit && !covers(limit, grants))
        throw new ActionError("You cannot grant permissions you do not have.", 403);
      return grants;
    }
    async function target(id: string) {
      const match = eq(customRoles.id, id);
      if (!limit) return match;
      const [role] = await db.select().from(customRoles).where(match);
      if (
        !role ||
        !covers(limit, role.permissions) ||
        (isPersonalPrincipal(principal) && principal.user.role === id)
      )
        throw new ActionError("You cannot manage this role.", 403);
      return and(match, eq(customRoles.permissions, role.permissions));
    }
    return { principal, db, validate, target };
  },
  intents: {
    create: {
      fields: roleFields,
      async handler(input, { db, validate }) {
        const [role] = await db
          .insert(customRoles)
          .values({
            id: `custom:${ulid()}`,
            name: input.name,
            permissions: validate(input),
          })
          .onConflictDoNothing({ target: customRoles.name })
          .returning({ id: customRoles.id });
        if (!role) throw new ActionError("A custom role with this name already exists.", 409);
        return ok("Role created");
      },
    },
    update: {
      fields: { ...roleFields, role_id: roleId },
      async handler(input, { db, validate, target }) {
        const [role] = await db
          .update(customRoles)
          .set({ name: input.name, permissions: validate(input) })
          .where(
            and(
              await target(input.role_id),
              notExists(
                db
                  .select({ id: customRoles.id })
                  .from(customRoles)
                  .where(and(eq(customRoles.name, input.name), ne(customRoles.id, input.role_id))),
              ),
            ),
          )
          .returning({ id: customRoles.id });
        if (!role)
          throw new ActionError("The role no longer exists or this name is already in use.", 409);
        return ok("Role updated");
      },
    },
    delete: {
      fields: { role_id: roleId },
      async handler(input, { db, target }) {
        const [role] = await db
          .delete(customRoles)
          .where(
            and(
              await target(input.role_id),
              notExists(
                db.select({ id: users.id }).from(users).where(eq(users.role, input.role_id)),
              ),
            ),
          )
          .returning({ id: customRoles.id });
        if (!role)
          throw new ActionError("The role no longer exists or is still assigned to users.", 409);
        return ok("Role deleted");
      },
    },
  },
});
