import { Info } from "lucide-react";
import { useMemo, useState } from "react";
import { data, useLocation, useSearchParams } from "react-router";

import Code from "~/components/code";
import Link from "~/components/link";
import PageError from "~/components/page-error";
import PageHeader from "~/components/page-header";
import {
  SortHeader,
  Table,
  TableBody,
  TableCell,
  TableHeader,
  type SortDirection,
} from "~/components/table";
import Tooltip from "~/components/tooltip";
import {
  agentsContext,
  appConfigContext,
  authContext,
  headscaleConfigContext,
  headscaleContext,
  headscaleLiveStoreContext,
  requestApiContext,
} from "~/server/context";
import { nodesResource, usersResource } from "~/server/headscale/live-store";
import { latestTailscaleVersion } from "~/server/tailscale-release";
import { isUserPrincipal } from "~/server/web/auth";
import { autoLink } from "~/server/web/link";
import { Capabilities } from "~/server/web/roles";
import {
  extractTagOwnerTags,
  mapNodes,
  sortAssignableTags,
  type PopulatedNode,
} from "~/utils/node-info";
import { toastClientAction } from "~/utils/toast";

import type { Route } from "./+types/overview";
import { MachineFilters } from "./components/machine-filters";
import MachineRow from "./components/machine-row";
import { MachineSearch } from "./components/machine-search";
import NewMachine from "./dialogs/new";
import { useMachineFilterParams } from "./hooks/use-machine-filter-params";
import { machineAction } from "./machine-actions";

export async function loader({ request, context }: Route.LoaderArgs) {
  const agentsFeature = context.get(agentsContext);
  const auth = context.get(authContext);
  const config = context.get(appConfigContext);
  const getRequestApi = context.get(requestApiContext);
  const headscale = context.get(headscaleContext);
  const headscaleConfig = context.get(headscaleConfigContext);
  const headscaleLiveStore = context.get(headscaleLiveStoreContext);

  const principal = await auth.require(request);
  if (
    !auth.can(principal, Capabilities.read_machines) &&
    !auth.can(principal, Capabilities.read_own_machines)
  ) {
    throw data("You don't have permission to view this page. Ask your administrator for access.", {
      status: 403,
    });
  }

  // The home page sends the `user` role here before its first device exists,
  // so the retry has to run here for the machine to show up once it registers.
  if (
    isUserPrincipal(principal) &&
    !principal.user.headscaleUserId &&
    !auth.can(principal, Capabilities.read_machines)
  ) {
    principal.user.headscaleUserId = await autoLink({ request, context }, principal);
  }

  const writablePermission = auth.can(principal, Capabilities.write_machines);

  const { api } = await getRequestApi(request);
  const [nodesSnap, usersSnap] = await Promise.all([
    headscaleLiveStore.get(nodesResource, api),
    headscaleLiveStore.get(usersResource, api),
  ]);
  // The `user` role only sees the machines of its linked Headscale user.
  const nodes = auth.visibleNodes(principal, nodesSnap.data);
  const users = auth.can(principal, Capabilities.read_users)
    ? usersSnap.data
    : usersSnap.data.filter(
        (user) => isUserPrincipal(principal) && user.id === principal.user.headscaleUserId,
      );

  const magic = headscaleConfig.getMagicDNSBaseDomain();

  const agents = agentsFeature.state === "enabled" ? agentsFeature.value : undefined;
  const [statsResult, policyResult] = await Promise.allSettled([
    agents?.lookup(nodes.map((node) => node.nodeKey)),
    api.policy.get(),
  ]);
  const stats = statsResult.status === "fulfilled" ? statsResult.value : undefined;
  const policy = policyResult.status === "fulfilled" ? policyResult.value.policy : undefined;
  const populatedNodes = mapNodes(nodes, stats);
  const supportsNodeOwnerChange = !headscale.capabilities.nodeOwnerIsImmutable;
  const supportsDisablingKeyExpiry = headscale.capabilities.keyExpiryCanBeDisabled;
  const agentSync = agents?.lastSync();

  return {
    agent: agentSync
      ? {
          syncedAt: agentSync.syncedAt?.toISOString() ?? null,
          nodeCount: agentSync.nodeCount,
          nodeKey: agents?.agentNodeKey(),
        }
      : undefined,
    access: Object.fromEntries(nodes.map((node) => [node.id, auth.nodeAccess(principal, node)])),
    existingTags: sortAssignableTags(nodes, policy),
    latestVersion: agents ? latestTailscaleVersion() : undefined,
    // `undefined` keeps the tag dialog from flagging every tag as undeclared.
    policyTags: extractTagOwnerTags(policy),
    magic,
    nodes,
    populatedNodes,
    publicServer: config.headscale.public_url,
    server: config.headscale.url,
    supportsNodeOwnerChange: supportsNodeOwnerChange,
    supportsDisablingKeyExpiry: supportsDisablingKeyExpiry,
    users,
    writable: writablePermission,
  };
}

export const action = machineAction;

export const clientAction = toastClientAction;

type SortField = "name" | "ip" | "version" | "lastSeen";

const STATUS_MATCH: Record<string, (n: PopulatedNode) => boolean> = {
  online: (n) => n.online && !n.expired,
  offline: (n) => !n.online && !n.expired,
  expired: (n) => n.expired,
};

const ROUTE_MATCH: Record<string, (n: PopulatedNode) => boolean> = {
  "exit-node": (n) => n.customRouting.exitRoutes.length > 0,
  subnet: (n) =>
    n.customRouting.subnetApprovedRoutes.length > 0 ||
    n.customRouting.subnetWaitingRoutes.length > 0,
};

export default function Page({ loaderData }: Route.ComponentProps) {
  const { key } = useLocation();
  const [searchParams] = useSearchParams();
  const [sortField, setSortField] = useState<SortField>("name");
  const [sortDirection, setSortDirection] = useState<SortDirection>("asc");

  // What was typed since the last navigation wins over the router's URL.
  const [typed, setTyped] = useState<{ key: string; query: string }>();
  const searchQuery = typed?.key === key ? typed.query : (searchParams.get("q") ?? "");
  const { filterUser, filterTag, filterStatus, filterRoute, hasActiveFilters } =
    useMachineFilterParams();

  // Navigating on each keystroke would reload the list and cancel live updates.
  function search(query: string) {
    setTyped({ key, query });

    const url = new URL(window.location.href);
    if (query) url.searchParams.set("q", query);
    else url.searchParams.delete("q");
    window.history.replaceState(window.history.state, "", url);
  }

  const filteredAndSortedNodes = useMemo(() => {
    const query = searchQuery.toLowerCase().trim();

    let nodes = loaderData.populatedNodes.filter(
      (node) =>
        (!query ||
          node.givenName.toLowerCase().includes(query) ||
          node.ipAddresses.some((ip) => ip.toLowerCase().includes(query))) &&
        (filterUser === null ||
          (filterUser === "tag-owned" ? !node.user : node.user?.name === filterUser)) &&
        (filterTag === null ||
          (filterTag === "untagged" ? node.tags.length === 0 : node.tags.includes(filterTag))) &&
        (filterStatus === null || STATUS_MATCH[filterStatus](node)) &&
        (filterRoute === null || ROUTE_MATCH[filterRoute](node)),
    );

    nodes = [...nodes].toSorted((a, b) => {
      let comparison = 0;

      switch (sortField) {
        case "name": {
          comparison = a.givenName.localeCompare(b.givenName);
          break;
        }
        case "ip": {
          const getIPv4 = (addresses: string[]) =>
            addresses.find((ip) => !ip.includes(":")) || addresses[0] || "";
          const ipA = getIPv4(a.ipAddresses);
          const ipB = getIPv4(b.ipAddresses);

          if (!ipA.includes(":") && !ipB.includes(":")) {
            const octetsA = ipA.split(".").map(Number);
            const octetsB = ipB.split(".").map(Number);
            for (let i = 0; i < 4; i++) {
              if (octetsA[i] !== octetsB[i]) {
                comparison = octetsA[i] - octetsB[i];
                break;
              }
            }
          } else {
            comparison = ipA.localeCompare(ipB);
          }
          break;
        }
        case "version": {
          const versionA = a.hostInfo?.IPNVersion?.split("-")[0] || "0";
          const versionB = b.hostInfo?.IPNVersion?.split("-")[0] || "0";
          const partsA = versionA.split(".").map(Number);
          const partsB = versionB.split(".").map(Number);
          const maxLen = Math.max(partsA.length, partsB.length);

          for (let i = 0; i < maxLen; i++) {
            const segA = partsA[i] || 0;
            const segB = partsB[i] || 0;
            if (segA !== segB) {
              comparison = segA - segB;
              break;
            }
          }
          break;
        }
        case "lastSeen": {
          if (a.online !== b.online) {
            comparison = a.online ? 1 : -1;
            break;
          }
          comparison = new Date(a.lastSeen).getTime() - new Date(b.lastSeen).getTime();
          break;
        }
      }

      return sortDirection === "asc" ? comparison : -comparison;
    });

    return nodes;
  }, [
    loaderData.populatedNodes,
    searchQuery,
    filterUser,
    filterTag,
    filterStatus,
    filterRoute,
    sortField,
    sortDirection,
  ]);

  const sortProps = { sortField, sortDirection, onSort: handleSort };

  function handleSort(field: SortField) {
    if (sortField === field) {
      setSortDirection((prev) => (prev === "asc" ? "desc" : "asc"));
    } else {
      setSortField(field);
      setSortDirection("asc");
    }
  }

  return (
    <>
      <PageHeader
        actions={
          <NewMachine
            canRegister={loaderData.writable}
            server={loaderData.publicServer ?? loaderData.server}
            users={loaderData.users}
          />
        }
        description={
          <>
            Devices connected to your tailnet.{" "}
            <Link external styled to="https://tailscale.com/kb/1372/manage-devices">
              Docs
            </Link>
          </>
        }
        title="Machines"
      />
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <MachineSearch initialQuery={searchQuery} key={key} onSearch={search} />
        <MachineFilters users={loaderData.users} populatedNodes={loaderData.populatedNodes} />
        <span className="text-muted ml-auto text-xs whitespace-nowrap tabular-nums">
          {searchQuery || hasActiveFilters
            ? `Showing ${filteredAndSortedNodes.length} of ${loaderData.populatedNodes.length} machines`
            : `${loaderData.populatedNodes.length} machines`}
        </span>
      </div>
      <Table>
        <thead>
          <tr>
            <SortHeader field="name" {...sortProps}>
              Name
            </SortHeader>
            <SortHeader
              className="w-1/4"
              field="ip"
              suffix={
                loaderData.magic ? (
                  <span className="ml-1 inline-flex align-middle">
                    <Tooltip
                      content={
                        <span className="font-normal">
                          Since MagicDNS is enabled, you can access devices based on their name and
                          also at <Code>[name].{loaderData.magic}</Code>
                        </span>
                      }
                    >
                      <Info className="size-3.5" />
                    </Tooltip>
                  </span>
                ) : undefined
              }
              {...sortProps}
            >
              Addresses
            </SortHeader>
            {loaderData.agent !== undefined ? (
              <SortHeader field="version" {...sortProps}>
                Version
              </SortHeader>
            ) : undefined}
            <SortHeader field="lastSeen" {...sortProps}>
              Last seen
            </SortHeader>
            <TableHeader className="w-12">
              <span className="sr-only">Actions</span>
            </TableHeader>
          </tr>
        </thead>
        <TableBody>
          {filteredAndSortedNodes.length === 0 ? (
            <tr>
              <TableCell
                className="text-muted py-8 text-center"
                colSpan={loaderData.agent !== undefined ? 5 : 4}
              >
                No machines match the current filters
              </TableCell>
            </tr>
          ) : (
            filteredAndSortedNodes.map((node) => (
              <MachineRow
                existingTags={loaderData.existingTags}
                policyTags={loaderData.policyTags}
                isAgent={
                  loaderData.agent !== undefined
                    ? node.nodeKey === loaderData.agent.nodeKey
                    : undefined
                }
                access={loaderData.access[node.id] ?? "none"}
                key={node.id}
                latestVersion={loaderData.latestVersion}
                magic={loaderData.magic}
                node={node}
                users={loaderData.users}
                supportsNodeOwnerChange={loaderData.supportsNodeOwnerChange}
                supportsDisablingKeyExpiry={loaderData.supportsDisablingKeyExpiry}
              />
            ))
          )}
        </TableBody>
      </Table>
    </>
  );
}

export function ErrorBoundary({ error }: Route.ErrorBoundaryProps) {
  return <PageError error={error} page="machines" />;
}
