// The machines page's Tag filter.

// The filter value for machines without a tag. Headscale tags always start with
// "tag:", so it can never be a real tag.
export const UNTAGGED = "untagged";

export interface TagFilterOption {
  value: string;
  label: string;
}

function hasTags(tags: readonly string[] | undefined): boolean {
  return (tags ?? []).some(Boolean);
}

export function matchesTagFilter(
  tags: readonly string[] | undefined,
  filter: string | null,
): boolean {
  if (filter === null) return true;
  if (filter === UNTAGGED) return !hasTags(tags);
  return tags?.includes(filter) ?? false;
}

// Every tag in use, sorted, led by "(no tag)" when some machines have none. No
// options at all when no machine has a tag: there is nothing to tell apart.
export function tagFilterOptions(
  nodes: readonly { tags?: readonly string[] }[],
): TagFilterOption[] {
  const tags = Array.from(new Set(nodes.flatMap((n) => n.tags ?? [])))
    .filter(Boolean)
    .sort();
  if (tags.length === 0) return [];
  const untagged = nodes.some((n) => !hasTags(n.tags));
  return [
    ...(untagged ? [{ value: UNTAGGED, label: "(no tag)" }] : []),
    ...tags.map((tag) => ({ value: tag, label: tag })),
  ];
}
