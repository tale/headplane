import { Ellipsis } from "lucide-react";
import { useState } from "react";
import { data, Form, redirect, useNavigation } from "react-router";

import Button from "~/components/button";
import Callout from "~/components/callout";
import Chip from "~/components/chip";
import CodeBlock from "~/components/code-block";
import Link from "~/components/link";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "~/components/menu";
import NumberInput from "~/components/number-input";
import PageHeader from "~/components/page-header";
import Select from "~/components/select";
import StatusCircle from "~/components/status-circle";
import { SwitchField } from "~/components/switch";
import { Table, TableBody, TableCell, TableHeader } from "~/components/table";
import Header from "~/layout/header";
import { ActionError } from "~/server/web/actions";
import { allows } from "~/server/web/scopes";
import { isNoExpiry, mapNodes } from "~/utils/node-info";

import DeleteDevice from "../machines/dialogs/delete";
import ExpireDevice from "../machines/dialogs/expire";
import RenameDevice from "../machines/dialogs/rename";
import Routes from "../machines/dialogs/routes";
import Tags from "../machines/dialogs/tags";
import type { Route } from "./+types/page";
import { ownsPersonalDevice, personalAccess } from "./access";
import { personalAction } from "./actions";

export function headers() {
  return { "Cache-Control": "private, no-store" };
}

export async function loader(args: Route.LoaderArgs) {
  try {
    const { principal, api, user, server, permissions, grants } = await personalAccess(args);
    const account = permissions.account
      ? {
          name: principal.profile.name,
          picture: principal.profile.picture,
          subject: principal.user.subject,
          email: principal.profile.email,
          username: user?.name ?? principal.profile.username,
        }
      : undefined;
    if (!user)
      return data({ account, server, permissions, linked: false as const }, { headers: headers() });

    const [nodes, directory] = await Promise.all([
      permissions.devices ? api.nodes.list() : [],
      permissions.directory || (permissions.allKeys && !api.preAuthKeys.listAll)
        ? api.users.list()
        : [],
    ]);
    const keys = permissions.allKeys
      ? api.preAuthKeys.listAll
        ? await api.preAuthKeys.listAll()
        : (await Promise.all(directory.map((u) => api.preAuthKeys.listForUser(u.id)))).flat()
      : permissions.keys
        ? await api.preAuthKeys.listForUser(user.id)
        : [];
    return data(
      {
        account,
        server,
        permissions,
        linked: true as const,
        userId: user.id,
        directory: permissions.directory ? directory.map(({ id, name }) => ({ id, name })) : [],
        devices: mapNodes(
          nodes.filter((node) => allows(grants, "devices.read", ownsPersonalDevice(node, user.id))),
        ).map((node) => {
          const own = ownsPersonalDevice(node, user.id);
          return {
            id: node.id,
            rename: allows(grants, "devices.rename", own),
            remove: allows(grants, "devices.delete", own),
            expire: allows(grants, "devices.expire", own),
            tags: allows(grants, "devices.tags") ? node.tags : undefined,
            routing: allows(grants, "devices.routes")
              ? { customRouting: node.customRouting, approvedRoutes: node.approvedRoutes }
              : undefined,
            givenName: node.givenName,
            addresses: node.ipAddresses,
            online: node.online,
          };
        }),
        keys: keys
          .filter(
            (key) =>
              key.user?.id &&
              !key.aclTags?.length &&
              allows(grants, "keys.read", key.user.id === user.id),
          )
          .map(({ id, createdAt, expiration, reusable, ephemeral, used, user: owner }) => ({
            ownerId: owner!.id,
            canExpire: allows(grants, "keys.expire", owner!.id === user.id),
            id,
            createdAt,
            expiration,
            reusable,
            ephemeral,
            used,
            expired: !isNoExpiry(expiration) && Date.parse(expiration) <= Date.now(),
          })),
      },
      { headers: headers() },
    );
  } catch (error) {
    if (error instanceof ActionError) {
      if (error.status === 401) return redirect("/login");
      throw data(error.message, { status: error.status });
    }
    throw error;
  }
}

export const action = personalAction;

function quoteCommandArgument(value: string) {
  return `"${value.replace(/["$`\\]/g, "\\$&")}"`;
}

function DeviceMenu({
  device,
}: {
  device: Extract<Route.ComponentProps["loaderData"], { linked: true }>["devices"][number];
}) {
  const [operation, setOperation] = useState<
    "rename" | "expire" | "delete" | "tags" | "routes" | null
  >(null);
  if (!device.rename && !device.expire && !device.remove && !device.tags && !device.routing)
    return null;
  const close = (open: boolean) => {
    if (!open) setOperation(null);
  };
  return (
    <>
      <Menu>
        <MenuTrigger
          aria-label={`Actions for ${device.givenName}`}
          className="text-muted hover:bg-hover size-7 rounded-md"
        >
          <Ellipsis className="size-4" />
        </MenuTrigger>
        <MenuContent align="end">
          {device.rename && <MenuItem onClick={() => setOperation("rename")}>Rename</MenuItem>}
          {device.tags && <MenuItem onClick={() => setOperation("tags")}>Edit tags</MenuItem>}
          {device.routing && (
            <MenuItem onClick={() => setOperation("routes")}>Edit routes</MenuItem>
          )}
          {device.expire && <MenuItem onClick={() => setOperation("expire")}>Expire</MenuItem>}
          {device.remove && (
            <MenuItem onClick={() => setOperation("delete")} variant="danger">
              Remove
            </MenuItem>
          )}
        </MenuContent>
      </Menu>
      {operation === "tags" && device.tags && (
        <Tags isOpen machine={{ ...device, tags: device.tags }} setIsOpen={close} />
      )}
      {operation === "routes" && device.routing && (
        <Routes isOpen node={{ ...device, ...device.routing }} setIsOpen={close} />
      )}
      {operation === "rename" && <RenameDevice isOpen machine={device} setIsOpen={close} />}
      {operation === "expire" && (
        <ExpireDevice intent="expire_device" isOpen machine={device} setIsOpen={close} />
      )}
      {operation === "delete" && <DeleteDevice isOpen machine={device} setIsOpen={close} />}
    </>
  );
}

export default function PersonalPage({ loaderData, actionData }: Route.ComponentProps) {
  const { account, permissions } = loaderData;
  const pending = useNavigation().state !== "idle";
  const newKey = actionData?.ok ? actionData.data?.key : undefined;

  return (
    <>
      <Header user={account ?? { name: "Account", subject: "" }} />
      <main className="container mt-4 mb-24 space-y-8">
        <PageHeader
          title="Personal self-service"
          description={
            account && [account.name, account.username, account.email].filter(Boolean).join(" · ")
          }
        />
        {(permissions.policy || permissions.dns || permissions.roles) && (
          <nav className="flex gap-4">
            {permissions.policy && (
              <Link styled to="/acls">
                Access control
              </Link>
            )}
            {permissions.dns && (
              <Link styled to="/dns">
                DNS
              </Link>
            )}
            {permissions.roles && (
              <Link styled to="/users/roles">
                Custom roles
              </Link>
            )}
          </nav>
        )}
        {loaderData.linked && permissions.directory && (
          <section>
            <PageHeader isSubpage title="Accounts" />
            <Table>
              <thead>
                <tr>
                  <TableHeader>ID</TableHeader>
                  <TableHeader>Username</TableHeader>
                </tr>
              </thead>
              <TableBody>
                {loaderData.directory.map((u) => (
                  <tr key={u.id}>
                    <TableCell>{u.id}</TableCell>
                    <TableCell>{u.name}</TableCell>
                  </tr>
                ))}
              </TableBody>
            </Table>
          </section>
        )}
        {loaderData.linked ? (
          <>
            {permissions.devices && (
              <section aria-label={permissions.allDevices ? "Devices" : "My devices"}>
                <PageHeader
                  isSubpage
                  title={permissions.allDevices ? "Devices" : "My devices"}
                  className="mb-2"
                />
                {loaderData.devices.length === 0 ? (
                  <p className="text-muted text-sm">No devices yet.</p>
                ) : (
                  <Table>
                    <thead>
                      <tr>
                        <TableHeader>Name</TableHeader>
                        <TableHeader>Addresses</TableHeader>
                        <TableHeader>Status</TableHeader>
                        {permissions.editDevices && (
                          <TableHeader>
                            <span className="sr-only">Actions</span>
                          </TableHeader>
                        )}
                      </tr>
                    </thead>
                    <TableBody>
                      {loaderData.devices.map((device) => (
                        <tr key={device.id}>
                          <TableCell className="font-medium">{device.givenName}</TableCell>
                          <TableCell className="text-muted">
                            {device.addresses.join(" · ")}
                          </TableCell>
                          <TableCell>
                            <span className="flex items-center gap-2">
                              <StatusCircle isOnline={device.online} />
                              {device.online ? "Online" : "Offline"}
                            </span>
                          </TableCell>
                          {permissions.editDevices && (
                            <TableCell className="text-right">
                              <DeviceMenu device={device} />
                            </TableCell>
                          )}
                        </tr>
                      ))}
                    </TableBody>
                  </Table>
                )}
              </section>
            )}
            {(permissions.keys || permissions.createKeys) && (
              <section
                aria-label={permissions.allKeys ? "Pre-auth keys" : "My pre-auth keys"}
                className="space-y-4"
              >
                <PageHeader
                  isSubpage
                  title={permissions.allKeys ? "Pre-auth keys" : "My pre-auth keys"}
                  className="mb-2"
                />
                {permissions.createKeys && (
                  <Form className="flex flex-wrap items-end gap-x-6 gap-y-4" method="POST">
                    {permissions.createForOthers && (
                      <Select
                        label="Account"
                        required
                        name="user_id"
                        defaultValue={loaderData.userId}
                        items={loaderData.directory.map((u) => ({
                          value: u.id,
                          label: u.name + " (#" + u.id + ")",
                        }))}
                      />
                    )}
                    <div className="w-36">
                      <NumberInput
                        defaultValue={1}
                        label="Expiry (days)"
                        max={365_000}
                        min={1}
                        name="expiry"
                        required
                      />
                    </div>
                    <div className="mb-1.5 flex flex-wrap gap-x-6 gap-y-3 text-sm">
                      <SwitchField label="Reusable" name="reusable" />
                      <SwitchField label="Ephemeral" name="ephemeral" />
                    </div>
                    <Button
                      disabled={pending}
                      name="intent"
                      type="submit"
                      value="create"
                      variant="primary"
                    >
                      Create auth key
                    </Button>
                  </Form>
                )}
                {newKey && (
                  <Callout title="Auth key created" variant="info">
                    <p>Copy and run this command on the device you want to connect.</p>
                    <div className="mt-2">
                      <CodeBlock>{`tailscale login --login-server=${quoteCommandArgument(loaderData.server)} --auth-key=${quoteCommandArgument(newKey)}`}</CodeBlock>
                    </div>
                    <details className="mt-2">
                      <summary className="cursor-pointer">Show auth key</summary>
                      <CodeBlock className="mt-2">{newKey}</CodeBlock>
                    </details>
                  </Callout>
                )}
                {actionData && !actionData.ok && (
                  <Callout variant="error">{Object.values(actionData.errors).join(" ")}</Callout>
                )}
                {actionData?.ok && !newKey && <Callout>{actionData.message}</Callout>}
                {permissions.keys &&
                  (loaderData.keys.length === 0 ? (
                    <p className="text-muted text-sm">No pre-auth keys yet.</p>
                  ) : (
                    <Table>
                      <thead>
                        <tr>
                          <TableHeader>Key</TableHeader>
                          <TableHeader>Type</TableHeader>
                          <TableHeader>Status</TableHeader>
                          <TableHeader>Expires</TableHeader>
                          <TableHeader>
                            <span className="sr-only">Actions</span>
                          </TableHeader>
                        </tr>
                      </thead>
                      <TableBody>
                        {loaderData.keys.map((key) => (
                          <tr key={key.id}>
                            <TableCell className="font-medium">
                              #{key.id}
                              {permissions.allKeys && (
                                <span className="text-muted"> · User #{key.ownerId}</span>
                              )}
                            </TableCell>
                            <TableCell>
                              <div className="flex flex-wrap gap-1">
                                <Chip text={key.reusable ? "Reusable" : "One-time"} />
                                {key.ephemeral && <Chip text="Ephemeral" />}
                              </div>
                            </TableCell>
                            <TableCell>
                              {key.expired
                                ? "Expired"
                                : key.used && !key.reusable
                                  ? "Used"
                                  : "Active"}
                            </TableCell>
                            <TableCell className="text-muted" suppressHydrationWarning>
                              {isNoExpiry(key.expiration)
                                ? "Never"
                                : new Date(key.expiration).toLocaleString()}
                            </TableCell>
                            <TableCell className="text-right">
                              {key.canExpire && !key.expired && (!key.used || key.reusable) && (
                                <Form method="POST">
                                  <input name="user_id" type="hidden" value={key.ownerId} />
                                  <input name="key_id" type="hidden" value={key.id} />
                                  <Button
                                    disabled={pending}
                                    name="intent"
                                    type="submit"
                                    value="expire"
                                  >
                                    Expire
                                  </Button>
                                </Form>
                              )}
                            </TableCell>
                          </tr>
                        ))}
                      </TableBody>
                    </Table>
                  ))}
              </section>
            )}
          </>
        ) : (
          (permissions.directory ||
            permissions.devices ||
            permissions.keys ||
            permissions.createKeys) && (
            <section className="max-w-prose">
              <Callout title="Connect your first device" variant="info">
                <p>
                  In Tailscale, connect to this server using the same SSO account, then refresh this
                  page.
                </p>
                <div className="mt-2">
                  <CodeBlock>{`tailscale up --login-server=${quoteCommandArgument(loaderData.server)}`}</CodeBlock>
                </div>
              </Callout>
            </section>
          )
        )}
      </main>
    </>
  );
}
