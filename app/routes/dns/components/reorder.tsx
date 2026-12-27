import { ArrowDown, ArrowUp } from "lucide-react";
import { type ReactElement, useState } from "react";
import { useFetcher } from "react-router";

import Button from "~/components/button";
import cn from "~/utils/cn";
import type { ActionResult } from "~/utils/form";

import { type Direction, moveItem } from "../reorder";

type Scope = Record<string, string>;

interface ReorderConfig<T> {
  // The submitted fields that identify the item, such as a record's name,
  // type and value.
  fields: (item: T) => Record<string, string>;
  label: (item: T) => string;
}

export interface ReorderHandle<T> {
  order: (list: T[], scope?: Scope) => T[];
  controls: (list: T[], index: number, scope?: Scope) => ReactElement;
  error: string | undefined;
}

/**
 * Optimistic up/down reordering for one or more lists that share an intent.
 * Pass `field` for a list of strings, or `config` for a list of objects,
 * describing how to submit and name an item. `scope` holds extra fields that
 * tell lists apart, such as the split DNS domain.
 */
export function useReorder(intent: string, field: string): ReorderHandle<string>;
export function useReorder<T>(intent: string, config: ReorderConfig<T>): ReorderHandle<T>;
export function useReorder<T>(
  intent: string,
  fieldOrConfig: string | ReorderConfig<T>,
): ReorderHandle<T> {
  const fetcher = useFetcher<ActionResult>();
  const [focusTarget, setFocusTarget] = useState<{ id: string; direction: Direction }>();
  const pending = fetcher.formData;

  const fieldsOf = (item: T): Record<string, string> =>
    typeof fieldOrConfig === "string"
      ? { [fieldOrConfig]: item as string }
      : fieldOrConfig.fields(item);
  const labelOf = (item: T): string =>
    typeof fieldOrConfig === "string" ? (item as string) : fieldOrConfig.label(item);
  const itemId = (item: T, scope: Scope) => idOf(fieldsOf(item), scope);

  function isPendingFor(scope: Scope) {
    return Object.entries(scope).every(([key, value]) => (pending?.get(key) ?? "") === value);
  }

  function order(list: T[], scope: Scope = {}) {
    if (!pending || !isPendingFor(scope)) {
      return list;
    }

    // A submit for an item that's since gone leaves the list alone.
    const index = list.findIndex((item) =>
      Object.entries(fieldsOf(item)).every(([key, value]) => pending.get(key) === value),
    );
    return moveItem(list, index, pending.get("direction") as Direction);
  }

  function move(item: T, direction: Direction, scope: Scope) {
    if (fetcher.state !== "idle") {
      return;
    }

    setFocusTarget({ id: itemId(item, scope), direction });
    fetcher.submit({ intent, ...fieldsOf(item), direction, ...scope }, { method: "POST" });
  }

  // Moving a row in the DOM drops focus, so the moved row's arrow takes it
  // back when it commits. At the end of the list that arrow is disabled and
  // the other one takes it instead.
  function focusRef(id: string, isEdge: (dir: Direction) => boolean, direction: Direction) {
    if (focusTarget?.id !== id) {
      return undefined;
    }

    const opposite = focusTarget.direction === "up" ? "down" : "up";
    const wanted = isEdge(focusTarget.direction) ? opposite : focusTarget.direction;
    return wanted === direction ? (el: HTMLButtonElement | null) => el?.focus() : undefined;
  }

  function controls(list: T[], index: number, scope: Scope = {}): ReactElement {
    const item = list[index];
    const id = itemId(item, scope);
    const isEdge = (dir: Direction) => (dir === "up" ? index === 0 : index === list.length - 1);
    const label = labelOf(item);

    return (
      <div
        className={cn(
          "flex opacity-0 transition-opacity",
          "group-hover/row:opacity-100 group-has-focus-visible/row:opacity-100",
          "pointer-coarse:opacity-100",
        )}
      >
        <Button
          aria-label={`Move ${label} up`}
          disabled={isEdge("up")}
          onClick={() => move(item, "up", scope)}
          onFocus={() => setFocusTarget(undefined)}
          ref={focusRef(id, isEdge, "up")}
          size="sm"
          variant="icon"
        >
          <ArrowUp className="size-4" />
        </Button>
        <Button
          aria-label={`Move ${label} down`}
          disabled={isEdge("down")}
          onClick={() => move(item, "down", scope)}
          onFocus={() => setFocusTarget(undefined)}
          ref={focusRef(id, isEdge, "down")}
          size="sm"
          variant="icon"
        >
          <ArrowDown className="size-4" />
        </Button>
      </div>
    );
  }

  return {
    order,
    controls,
    error:
      fetcher.data?.ok === false ? (fetcher.data.errors.form ?? "Couldn't reorder.") : undefined,
  };
}

function idOf(fields: Record<string, string>, scope: Scope) {
  const sort = (entries: Record<string, string>) =>
    Object.entries(entries).sort(([a], [b]) => a.localeCompare(b));
  return JSON.stringify([sort(fields), sort(scope)]);
}
