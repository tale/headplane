export type Direction = "up" | "down";

// Hands back the same list when there's nowhere to move, so callers can tell
// an edge-of-list move from one that wrote.
export function moveItem<T>(list: T[], index: number, direction: Direction): T[] {
  const to = direction === "up" ? index - 1 : index + 1;
  if (index < 0 || index >= list.length || to < 0 || to >= list.length) {
    return list;
  }

  const moved = [...list];
  [moved[index], moved[to]] = [moved[to], moved[index]];
  return moved;
}
