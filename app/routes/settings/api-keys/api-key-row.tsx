import Chip from "~/components/chip";
import { TableCell } from "~/components/table";
import { isNoExpiry } from "~/utils/node-info";
import { formatTimeDelta, formatTimeUntil } from "~/utils/time";

import DeleteApiKey from "./dialogs/delete-api-key";
import ExpireApiKey from "./dialogs/expire-api-key";

interface Props {
  apiKey: {
    id: string;
    prefix: string;
    createdAt: string;
    lastSeen: string | null;
    expiration: string | null;
    expired: boolean;
    isServerKey: boolean;
    isSessionKey: boolean;
  };
}

export default function ApiKeyRow({ apiKey }: Props) {
  const createdAt = new Date(apiKey.createdAt);
  const lastSeen = isNoExpiry(apiKey.lastSeen) ? null : new Date(apiKey.lastSeen!);
  const expiration = isNoExpiry(apiKey.expiration) ? null : new Date(apiKey.expiration!);
  const isProtected = apiKey.isServerKey || apiKey.isSessionKey;

  return (
    <tr>
      <TableCell>
        <div className="font-mono text-xs break-all">{apiKey.prefix}</div>
        {(apiKey.isServerKey || apiKey.isSessionKey) && (
          <div className="text-muted mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
            {apiKey.isServerKey && <Chip text="Headplane's key" />}
            {apiKey.isSessionKey && <Chip text="This session" />}
          </div>
        )}
      </TableCell>
      <TableCell
        className="text-muted whitespace-nowrap"
        suppressHydrationWarning
        title={createdAt.toLocaleString()}
      >
        {formatTimeDelta(createdAt)}
      </TableCell>
      <TableCell
        className="text-muted whitespace-nowrap"
        suppressHydrationWarning={lastSeen !== null}
        title={lastSeen?.toLocaleString()}
      >
        {lastSeen ? formatTimeDelta(lastSeen) : "Not reported"}
      </TableCell>
      <TableCell
        className={apiKey.expired ? "text-muted whitespace-nowrap" : "whitespace-nowrap"}
        suppressHydrationWarning={expiration !== null}
        title={expiration?.toLocaleString()}
      >
        {!expiration
          ? "Never"
          : apiKey.expired
            ? `Expired ${formatTimeDelta(expiration)}`
            : formatTimeUntil(expiration)}
      </TableCell>
      <TableCell className="py-1.5 text-right align-middle">
        {!isProtected && (
          <div className="flex justify-end gap-1">
            {!apiKey.expired && <ExpireApiKey prefix={apiKey.prefix} />}
            <DeleteApiKey prefix={apiKey.prefix} />
          </div>
        )}
      </TableCell>
    </tr>
  );
}
