import { ArrowUp } from "lucide-react";
import { useMemo } from "react";

import Chip from "~/components/chip";
import Link from "~/components/link";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "~/components/menu";
import StatusCircle from "~/components/status-circle";
import Tooltip from "~/components/tooltip";
import type { User } from "~/types";
import { copyToClipboard } from "~/utils/copy";
import * as hinfo from "~/utils/host-info";
import type { PopulatedNode } from "~/utils/node-info";
import { formatTimeDelta } from "~/utils/time";
import toast from "~/utils/toast";
import { getUserDisplayName } from "~/utils/user";

import { mapTagsToComponents, uiTagsForNode } from "./machine-row";
import MenuOptions from "./menu";

interface Props {
  node: PopulatedNode;
  users: User[];
  isAgent?: boolean;
  latestVersion?: string;
  magic?: string;
  isDisabled?: boolean;
  existingTags?: string[];
  policyTags?: string[];
  supportsNodeOwnerChange: boolean;
  supportsDisablingKeyExpiry: boolean;
}

/**
 * Mobile-only rendering of a machine. The desktop view is a wide table that
 * forces horizontal scrolling on phones; this stacks the same information
 * vertically inside a card instead.
 */
export default function MachineCard({
  node,
  users,
  isAgent,
  latestVersion,
  magic,
  isDisabled,
  existingTags,
  policyTags,
  supportsNodeOwnerChange,
  supportsDisablingKeyExpiry,
}: Props) {
  const uiTags = useMemo(() => uiTagsForNode(node, isAgent), [node, isAgent]);
  const isConnected = node.online && !node.expired;

  const addresses = useMemo(() => {
    const list = node.ipAddresses.map((ip) => ({
      label: ip.includes(":") ? "IPv6" : "IPv4",
      value: ip,
    }));

    list.sort((a, b) => a.label.localeCompare(b.label));
    if (magic) {
      list.push({ label: "MagicDNS", value: `${node.givenName}.${magic}` });
    }

    return list;
  }, [magic, node.givenName, node.ipAddresses]);

  const hasUpdate =
    latestVersion !== undefined &&
    node.hostInfo !== undefined &&
    hinfo.isUpdateAvailable(node.hostInfo, latestVersion);

  return (
    <div className="border-line bg-surface hover:bg-hover rounded-lg border p-4">
      <div className="flex items-start justify-between gap-2">
        <Link className="group/link min-w-0" to={`/machines/${node.id}`}>
          <p className="group-hover/link:text-accent truncate text-base leading-snug font-semibold">
            {node.givenName}
          </p>
          <p className="text-muted truncate text-sm">
            {node.user ? getUserDisplayName(node.user) : "Tag-owned"}
          </p>
        </Link>
        <MenuOptions
          existingTags={existingTags}
          policyTags={policyTags}
          isDisabled={isDisabled}
          isFullButton
          magic={magic}
          node={node}
          users={users}
          supportsNodeOwnerChange={supportsNodeOwnerChange}
          supportsDisablingKeyExpiry={supportsDisablingKeyExpiry}
        />
      </div>

      {(uiTags.length > 0 || (node.tags?.length ?? 0) > 0) && (
        <div className="mt-2 flex flex-wrap gap-1">
          {mapTagsToComponents(node, uiTags)}
          {node.tags?.map((tag) => (
            <Chip key={tag} text={tag} />
          ))}
        </div>
      )}

      <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5 text-sm">
        <dt className="text-muted">Address</dt>
        <dd className="min-w-0">
          <Menu>
            <MenuTrigger className="hover:bg-hover -mx-1 rounded-sm px-1 font-mono">
              <span className="break-anywhere">{addresses[0]?.value}</span>
            </MenuTrigger>
            <MenuContent>
              {addresses.map(({ label, value }) => (
                <MenuItem
                  key={value}
                  onClick={async () => {
                    const isCopied = await copyToClipboard(value);
                    toast(isCopied ? `Copied ${value}` : "Copy failed. Copy the address manually.");
                  }}
                >
                  <div className="flex w-full items-center justify-between gap-x-6">
                    <div>
                      <p className="text-muted text-xs">{label}</p>
                      <p className="font-mono text-sm">{value}</p>
                    </div>
                  </div>
                </MenuItem>
              ))}
            </MenuContent>
          </Menu>
        </dd>

        {isAgent !== undefined ? (
          <>
            <dt className="text-muted">Version</dt>
            <dd className="min-w-0">
              {node.hostInfo !== undefined ? (
                <>
                  <span className="flex items-center gap-x-1">
                    <span className="break-anywhere font-mono">
                      {hinfo.getTSVersion(node.hostInfo)}
                    </span>
                    {hasUpdate ? (
                      <Tooltip content={`Tailscale ${latestVersion} is available.`}>
                        <span className="bg-warn-subtle text-warn inline-flex size-4 items-center justify-center rounded-full">
                          <ArrowUp
                            aria-label="Update available"
                            className="size-3"
                            strokeWidth={2.75}
                          />
                        </span>
                      </Tooltip>
                    ) : undefined}
                  </span>
                  <span className="text-muted block truncate text-xs">
                    {hinfo.getOSInfo(node.hostInfo)}
                  </span>
                </>
              ) : (
                <span className="text-muted">Unknown</span>
              )}
            </dd>
          </>
        ) : undefined}

        <dt className="text-muted">Status</dt>
        <dd className="flex items-center gap-1.5">
          <StatusCircle isExpired={node.expired} isOnline={isConnected} />
          <span suppressHydrationWarning>
            {isConnected ? (
              <span className="text-ok">Connected</span>
            ) : (
              formatTimeDelta(new Date(node.lastSeen))
            )}
          </span>
        </dd>
      </dl>
    </div>
  );
}
