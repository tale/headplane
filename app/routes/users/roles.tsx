import { asc, eq, count } from "drizzle-orm";
import { useState } from "react";

import ActionDialog from "~/components/action-dialog";
import Button from "~/components/button";
import Input from "~/components/input";
import Link from "~/components/link";
import PageError from "~/components/page-error";
import PageHeader from "~/components/page-header";
import Select from "~/components/select";
import Switch from "~/components/switch";
import { Table, TableBody, TableCell, TableHeader } from "~/components/table";
import { authContext, dbContext } from "~/server/context";
import { customRoles, users } from "~/server/db/schema";
import { delegationLimit, isPersonalPrincipal } from "~/server/web/auth";
import { Capabilities, mapRoleToName, roleTemplate } from "~/server/web/roles";
import {
  allows,
  changeScope,
  covers,
  globalActions,
  permissions,
  resources,
  type Grants,
  type Scope,
} from "~/server/web/scopes";
import { toastClientAction } from "~/utils/toast";

import type { Route } from "./+types/roles";
import { rolesAction } from "./roles-actions";

export async function loader({ request, context }: Route.LoaderArgs) {
  const principal = await context
    .get(authContext)
    .requireCapability(request, Capabilities.manage_roles);
  const db = context.get(dbContext);
  const roles = await db
    .select({
      id: customRoles.id,
      name: customRoles.name,
      permissions: customRoles.permissions,
      assigned: count(users.id),
    })
    .from(customRoles)
    .leftJoin(users, eq(users.role, customRoles.id))
    .groupBy(customRoles.id)
    .orderBy(asc(customRoles.name));
  const limit = delegationLimit(principal);
  if (limit) {
    return {
      scoped: isPersonalPrincipal(principal),
      limit,
      roles: roles.filter(
        (role) =>
          (!isPersonalPrincipal(principal) || role.id !== principal.user.role) &&
          covers(limit, role.permissions),
      ),
    };
  }
  return { scoped: false, roles, limit: undefined };
}

export const action = rolesAction;
export const clientAction = toastClientAction;
const labels = { ...resources, ...globalActions };
type RoleData = Route.ComponentProps["loaderData"];

function RoleEditor({ role, data }: { role?: RoleData["roles"][number]; data: RoleData }) {
  const [grants, setGrants] = useState<Grants>(role?.permissions ?? {});
  const templates = [
    ...(["personal", "viewer", "auditor", "it_admin", "network_admin", "admin"] as const).map(
      (id) => ({ id, name: mapRoleToName(id), permissions: roleTemplate(id) }),
    ),
    ...data.roles,
  ].filter((t) => !data.limit || covers(data.limit, t.permissions));
  return (
    <ActionDialog
      title={role ? `Edit ${role.name}` : "Create role"}
      description={
        role
          ? `Changes apply to ${role.assigned} assigned accounts on their next request.`
          : "Own covers the verified account and its untagged devices and keys. All covers every account."
      }
      onOpenChange={(open) => {
        if (open) setGrants(role?.permissions ?? {});
      }}
      intent={role ? "update" : "create"}
      fields={role ? { role_id: role.id } : undefined}
      submitLabel={role ? "Save changes" : "Create role"}
      trigger={
        <Button variant={role ? undefined : "primary"}>{role ? "Edit" : "Create role"}</Button>
      }
    >
      <Input defaultValue={role?.name} label="Role name" maxLength={60} name="name" required />
      {!role && templates.length > 0 && (
        <Select
          label="Copy permissions"
          placeholder="Choose a template"
          items={templates.map((t) => ({ value: t.id, label: t.name }))}
          onValueChange={(value) => {
            const template = templates.find((t) => t.id === value);
            if (template) setGrants(template.permissions);
          }}
        />
      )}
      <fieldset className="max-h-[45vh] space-y-2 overflow-y-auto p-1">
        <legend className="font-medium">Permissions</legend>
        {permissions.map((key) => {
          const scoped = Object.hasOwn(resources, key);
          if (data.limit && !data.limit[key]) return null;
          return (
            <label className="flex items-center justify-between gap-2 text-sm" key={key}>
              {labels[key]}
              {grants[key] && (
                <input type="hidden" name="permissions" value={key + ":" + grants[key]} />
              )}
              {scoped ? (
                <select
                  className="focus-ring rounded-md border px-2 py-1"
                  value={grants[key] ?? "none"}
                  onChange={(e) => setGrants(changeScope(grants, key, e.target.value as Scope))}
                >
                  <option value="none">None</option>
                  <option value="own">Own</option>
                  {(!data.limit || allows(data.limit, key)) && <option value="all">All</option>}
                </select>
              ) : (
                <Switch
                  label={labels[key]}
                  checked={!!grants[key]}
                  onCheckedChange={(checked) =>
                    setGrants(changeScope(grants, key, checked ? "all" : "none"))
                  }
                />
              )}
            </label>
          );
        })}
      </fieldset>
    </ActionDialog>
  );
}

export default function Page({ loaderData }: Route.ComponentProps) {
  return (
    <>
      {!loaderData.scoped && (
        <Link to="/users" className="text-accent text-sm hover:underline">
          Back to Users
        </Link>
      )}
      <PageHeader
        title="Custom roles"
        description="Define access to accounts, devices, keys and network settings."
        actions={<RoleEditor data={loaderData} />}
      />
      {loaderData.roles.length === 0 ? (
        <p className="text-muted text-sm">No custom roles yet.</p>
      ) : (
        <Table>
          <thead>
            <tr>
              <TableHeader>Role</TableHeader>
              <TableHeader>Permissions</TableHeader>
              <TableHeader>
                <span className="sr-only">Actions</span>
              </TableHeader>
            </tr>
          </thead>
          <TableBody>
            {loaderData.roles.map((role) => (
              <tr key={role.id}>
                <TableCell className="font-medium">{role.name}</TableCell>
                <TableCell>
                  {permissions
                    .filter((permission) => role.permissions[permission])
                    .map(
                      (permission) =>
                        labels[permission] + " (" + role.permissions[permission] + ")",
                    )
                    .join(" · ")}
                </TableCell>
                <TableCell>
                  <div className="flex justify-end gap-2">
                    <RoleEditor
                      data={loaderData}
                      role={role}
                      key={JSON.stringify(role.permissions)}
                    />
                    <ActionDialog
                      description="Reassign users with this role before deleting it."
                      fields={{ role_id: role.id }}
                      intent="delete"
                      isDestructive
                      submitLabel="Delete role"
                      title={`Delete ${role.name}?`}
                      trigger={<Button disabled={role.assigned > 0}>Delete</Button>}
                    />
                  </div>
                </TableCell>
              </tr>
            ))}
          </TableBody>
        </Table>
      )}
    </>
  );
}

export function ErrorBoundary({ error }: Route.ErrorBoundaryProps) {
  return <PageError error={error} page="custom roles" />;
}
