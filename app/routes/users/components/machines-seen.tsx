import { formatTimeDelta } from "~/utils/time";
import { useDateTime } from "~/utils/use-date-time";

interface MachinesSeenProps {
  machines: { online: boolean; lastSeen: string }[];
}

export default function MachinesSeen({ machines }: MachinesSeenProps) {
  const { formatDateTime } = useDateTime();
  if (machines.length === 0) {
    return <span className="text-muted">No machines</span>;
  }

  if (machines.some((machine) => machine.online)) {
    return <span className="text-ok">Connected</span>;
  }

  const lastSeen = new Date(Math.max(...machines.map((m) => new Date(m.lastSeen).getTime())));
  return (
    <span className="text-muted" suppressHydrationWarning title={formatDateTime(lastSeen)}>
      {formatTimeDelta(lastSeen)}
    </span>
  );
}
