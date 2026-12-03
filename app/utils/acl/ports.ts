import type { PortRange } from "./model";

const ALL_PORTS: PortRange = { start: 0, end: 65535 };

/** Fuses ranges that overlap or touch, so `2456,2457,2458` reads as `2456-2458`. */
export function mergePortRanges(ports: PortRange[]): PortRange[] {
  if (ports.length === 0) return [];

  const sorted = [...ports].sort((a, b) => a.start - b.start || a.end - b.end);
  const merged: PortRange[] = [{ ...sorted[0] }];

  for (const range of sorted.slice(1)) {
    const last = merged[merged.length - 1];
    if (range.start <= last.end + 1) last.end = Math.max(last.end, range.end);
    else merged.push({ ...range });
  }

  return merged;
}

export function isAllPorts(ports: PortRange[]): boolean {
  const merged = mergePortRanges(ports);
  return (
    merged.length === 1 && merged[0].start === ALL_PORTS.start && merged[0].end === ALL_PORTS.end
  );
}

export function portTokens(ports: PortRange[]): string[] {
  if (isAllPorts(ports)) return ["*"];
  return mergePortRanges(ports).map((range) =>
    range.start === range.end ? String(range.start) : `${range.start}-${range.end}`,
  );
}

export function formatPorts(ports: PortRange[]): string {
  return portTokens(ports).join(", ");
}

export function countPorts(ports: PortRange[]): number {
  return mergePortRanges(ports).reduce((total, range) => total + (range.end - range.start + 1), 0);
}

/** For a card header: the values when few, a count when many (a truncated list hides the rest). */
export function summarisePorts(ports: PortRange[]): string {
  if (isAllPorts(ports)) return "all ports";

  const tokens = portTokens(ports);
  if (tokens.length === 0) return "no ports";
  if (tokens.length <= 3) return tokens.join(", ");
  return `${countPorts(ports)} ports`;
}
