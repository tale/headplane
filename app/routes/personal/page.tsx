import { data, Form, redirect, useNavigation } from "react-router";

import Button from "~/components/button";
import Callout from "~/components/callout";
import Chip from "~/components/chip";
import CodeBlock from "~/components/code-block";
import NumberInput from "~/components/number-input";
import PageHeader from "~/components/page-header";
import StatusCircle from "~/components/status-circle";
import { SwitchField } from "~/components/switch";
import { Table, TableBody, TableCell, TableHeader } from "~/components/table";
import Header from "~/layout/header";
import { ActionError } from "~/server/web/actions";

import type { Route } from "./+types/page";
import { personalAccess } from "./access";
import { personalAction } from "./actions";

export function headers() {
  return { "Cache-Control": "private, no-store" };
}

export async function loader(args: Route.LoaderArgs) {
  try {
    const { principal, api, user, server } = await personalAccess(args);
    const account = {
      name: principal.profile.name,
      picture: principal.profile.picture,
      subject: principal.user.subject,
      email: principal.profile.email,
      username: user?.name ?? principal.profile.username,
    };
    if (!user) return data({ account, server, linked: false as const }, { headers: headers() });

    const [nodes, keys] = await Promise.all([
      api.nodes.list(),
      api.preAuthKeys.listForUser(user.id),
    ]);
    return data(
      {
        account,
        server,
        linked: true as const,
        devices: nodes
          .filter((node) => node.user?.id === user.id && node.tags.length === 0)
          .map((node) => ({
            id: node.id,
            name: node.givenName,
            addresses: node.ipAddresses,
            online: node.online,
          })),
        keys: keys
          .filter((key) => !key.aclTags?.length)
          .map(({ id, createdAt, expiration, reusable, ephemeral, used }) => ({
            id,
            createdAt,
            expiration,
            reusable,
            ephemeral,
            used,
            expired: Date.parse(expiration) <= Date.now(),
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

export default function PersonalPage({ loaderData, actionData }: Route.ComponentProps) {
  const { account } = loaderData;
  const pending = useNavigation().state !== "idle";
  const newKey = actionData?.ok ? actionData.data?.key : undefined;

  return (
    <>
      <Header user={account} />
      <main className="container mt-4 mb-24 space-y-8">
        <PageHeader
          title="Personal self-service"
          description={[account.name, account.username, account.email].filter(Boolean).join(" · ")}
        />
        {loaderData.linked ? (
          <>
            <section aria-label="My devices">
              <PageHeader isSubpage title="My devices" className="mb-2" />
              {loaderData.devices.length === 0 ? (
                <p className="text-muted text-sm">No personal devices yet.</p>
              ) : (
                <Table>
                  <thead>
                    <tr>
                      <TableHeader>Name</TableHeader>
                      <TableHeader>Addresses</TableHeader>
                      <TableHeader>Status</TableHeader>
                    </tr>
                  </thead>
                  <TableBody>
                    {loaderData.devices.map((device) => (
                      <tr key={device.id}>
                        <TableCell className="font-medium">{device.name}</TableCell>
                        <TableCell className="text-muted">{device.addresses.join(" · ")}</TableCell>
                        <TableCell>
                          <span className="flex items-center gap-2">
                            <StatusCircle isOnline={device.online} />
                            {device.online ? "Online" : "Offline"}
                          </span>
                        </TableCell>
                      </tr>
                    ))}
                  </TableBody>
                </Table>
              )}
            </section>
            <section aria-label="My pre-auth keys" className="space-y-4">
              <PageHeader isSubpage title="My pre-auth keys" className="mb-2" />
              <Form className="flex flex-wrap items-end gap-x-6 gap-y-4" method="POST">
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
              {actionData?.ok && !newKey && <Callout>Auth key expired.</Callout>}
              {loaderData.keys.length === 0 ? (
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
                        <TableCell className="font-medium">#{key.id}</TableCell>
                        <TableCell>
                          <div className="flex flex-wrap gap-1">
                            <Chip text={key.reusable ? "Reusable" : "One-time"} />
                            {key.ephemeral && <Chip text="Ephemeral" />}
                          </div>
                        </TableCell>
                        <TableCell>
                          {key.expired ? "Expired" : key.used && !key.reusable ? "Used" : "Active"}
                        </TableCell>
                        <TableCell className="text-muted" suppressHydrationWarning>
                          {new Date(key.expiration).toLocaleString()}
                        </TableCell>
                        <TableCell className="text-right">
                          {!key.expired && (!key.used || key.reusable) && (
                            <Form method="POST">
                              <input name="key_id" type="hidden" value={key.id} />
                              <Button disabled={pending} name="intent" type="submit" value="expire">
                                Expire
                              </Button>
                            </Form>
                          )}
                        </TableCell>
                      </tr>
                    ))}
                  </TableBody>
                </Table>
              )}
            </section>
          </>
        ) : (
          <section className="max-w-prose">
            <Callout title="Connect your first device" variant="info">
              <p>
                In Tailscale, connect to this server using the same Gitea account, then refresh this
                page.
              </p>
              <div className="mt-2">
                <CodeBlock>{`tailscale up --login-server=${loaderData.server}`}</CodeBlock>
              </div>
            </Callout>
          </section>
        )}
      </main>
    </>
  );
}
