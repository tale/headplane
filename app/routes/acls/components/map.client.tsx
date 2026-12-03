import {
  Background,
  BaseEdge,
  Controls,
  EdgeLabelRenderer,
  type Edge,
  type EdgeProps,
  getBezierPath,
  getStraightPath,
  Handle,
  type InternalNode,
  type Node,
  type NodeProps,
  Panel,
  Position,
  ReactFlow,
  type ReactFlowInstance,
  useEdgesState,
  useInternalNode,
  useNodesState,
} from "@xyflow/react";

import "@xyflow/react/dist/style.css";
import {
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  CircleAlert,
  Eye,
  EyeOff,
  Focus,
  FunnelX,
  Globe,
  ListFilter,
  Monitor,
  Network,
  Search,
  Tag,
  ToggleLeft,
  ToggleRight,
  User,
  X,
} from "lucide-react";
import {
  Fragment,
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useSearchParams } from "react-router";

import Tooltip from "~/components/tooltip";
import { evaluatePolicy } from "~/utils/acl/evaluate";
import {
  type AclEdge,
  type AclEvaluation,
  type AclNode,
  type EdgeRule,
  INTERNET,
  isSubnetNodeId,
  type PortRange,
  type RuleSection,
} from "~/utils/acl/model";
import { aggregateByUser, isUserNodeId, ownerOf, sortByOwner } from "~/utils/acl/owners";
import { portTokens, summarisePorts } from "~/utils/acl/ports";
import cn from "~/utils/cn";

interface ReachabilityMapProps {
  nodes: AclNode[];
  /** Every user, so users without devices still appear in the user view. */
  users: string[];
  /** The SAVED policy — the map shows what is actually being enforced. */
  policy: string;
  /** The editor buffer has diverged from it, so the map is not your draft. */
  unsaved?: boolean;
}

// CSS tokens from app/tokens.css so light/dark flips need no JS recomputation.
const ACCENT = {
  selected: "var(--hp-accent)",
  out: "var(--hp-ok)",
  in: "var(--hp-warn)",
  both: "var(--hp-flow-both)",
  idle: "var(--hp-flow-idle)",
} as const;

type Role = keyof typeof ACCENT;
type EdgeDirectionRole = "out" | "in" | "both" | "idle";
type NodeKind = "device" | "tagged" | "user" | "internet" | "subnet";
type Direction = "all" | "in" | "out";

const DIMMED_EDGE_OPACITY = 0.22;

const MARKER_ID = {
  out: "hp-arrow-out",
  in: "hp-arrow-in",
  both: "hp-arrow-both",
  selected: "hp-arrow-selected",
  selectedOpen: "hp-arrow-selected-open",
  idle: "hp-arrow-idle",
} as const;

const DIRECTION_ACTIVE_CLASS = {
  all: "border-line-strong bg-subtle text-fg",
  in: "border-warn bg-warn-subtle text-fg",
  out: "border-ok bg-ok-subtle text-fg",
} as const;

const DIRECTION_DOT_CLASS = {
  in: "bg-warn",
  out: "bg-ok",
} as const;

/** Stable identity, so passing "no filter" is not a new object every render. */
const EMPTY_SET = new Set<string>();

const COLUMN_GAP = 340;
const ROW_GAP = 72;

/**
 * Fallback only, used for the frame before the real height is measured and for
 * the empty states. A constant cannot be correct in every state: the unsaved
 * banner and the warnings block both change how much room is left, so
 * `useAvailableHeight` measures instead. See there for why.
 */
const MAP_HEIGHT = "calc(var(--height-editor) - 5.5rem)";

const MIN_MAP_HEIGHT = 320;

/**
 * Asymmetric on purpose: the canvas has overlays in two corners, and fitting
 * the graph edge-to-edge parks nodes underneath them. Extra room at the bottom
 * clears the legend (bottom-right) and the zoom controls (bottom-left), with a
 * little more on the left for the controls' width.
 */
const FIT_PADDING = (() => {
  return {
    // Clears the collapsed filter button at top-left. The expanded picker is
    // deliberately NOT reserved for: it is a popover you are interacting with,
    // and reflowing the whole graph every time it opens would be worse than
    // it briefly covering a node.
    top: "64px",
    right: "24px",
    bottom: "96px",
    left: "56px",
  } as const;
})();

// Wider lane separation so fixed 9px arrowheads keep clean daylight between opposite legs.
const LANE_SPREAD = 6;
const LANE_INTERACTION = 12;

/** Layout positions are node centres; see the `nodeOrigin` prop for why. */
const NODE_ORIGIN: [number, number] = [0.5, 0.5];

/** Fixed arrowhead length in userSpaceOnUse pixels (matches FlowMarkers). */
const ARROW_LENGTH = 9;

function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState(() =>
    typeof window !== "undefined"
      ? window.matchMedia("(prefers-reduced-motion: reduce)").matches
      : false,
  );

  useEffect(() => {
    const media = window.matchMedia("(prefers-reduced-motion: reduce)");
    const onChange = () => setReduced(media.matches);
    media.addEventListener("change", onChange);
    return () => media.removeEventListener("change", onChange);
  }, []);

  return reduced;
}

/**
 * Size the map so the page fills the viewport exactly and does not scroll.
 *
 * Measured, not computed from the parts: enumerating every contributor (tabs,
 * toolbar, warnings, `<main>`'s 96px margin, the fixed footer) mis-sizes the
 * canvas silently when one is missed. Shrinking the map shrinks the document
 * one-for-one, so adjusting by the measured overflow converges in one pass,
 * and slack reads as a negative overflow so the map grows into it.
 */
function useAvailableHeight(ref: RefObject<HTMLElement | null>, watch: unknown[]): number | null {
  const [height, setHeight] = useState<number | null>(null);

  // Layout effect, not effect: this runs before paint, so the canvas is
  // already its final size when React Flow initialises. Measuring afterwards
  // meant a resize on every arrival, and React Flow keeps its viewport
  // transform across resizes. Safe here — this module is client-only.
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;

    const measure = () => {
      const current = element.getBoundingClientRect().height;
      if (current === 0) return; // not laid out yet; a later pass will catch it

      // The page's real content bottom, in document space. `scrollHeight` is
      // no use here: it never reports less than the viewport height, so a page
      // SHORTER than the viewport looks like a perfect fit and the map could
      // only ever shrink — which is how it ended up small with a large gap
      // beneath it. Deriving the bottom from rects reports slack as a negative
      // overflow, so the map grows into it.
      const container = element.closest("main") ?? document.body;
      const documentTop = document.documentElement.getBoundingClientRect().top;
      const marginBottom = Number.parseFloat(getComputedStyle(container).marginBottom) || 0;
      const contentBottom = container.getBoundingClientRect().bottom - documentTop + marginBottom;

      const overflow = contentBottom - window.innerHeight;
      if (Math.abs(overflow) <= 1) return; // already exact, ignore rounding

      const next = Math.max(MIN_MAP_HEIGHT, Math.round(current - overflow));
      setHeight((previous) => (previous === next ? previous : next));
    };

    // A couple of settling passes: the first runs before paint, the rest after
    // scrollbars, fonts and scroll clamping have resolved. Bounded, so it can
    // never spin.
    let frame = 0;
    const settle = (remaining: number) => {
      measure();
      if (remaining > 0) frame = requestAnimationFrame(() => settle(remaining - 1));
    };

    const onResize = () => settle(1);
    settle(2);
    window.addEventListener("resize", onResize);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("resize", onResize);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, watch);

  return height;
}

/** URL search params backing the map's selection. Kept in sync with overview.tsx. */
const PARAM = {
  node: "node",
  flow: "flow",
  edge: "edge",
  tab: "tab",
  rule: "rule",
  section: "section",
  token: "token",
  only: "only",
  hide: "hide",
  suspend: "qoff",
  animate: "anim",
  view: "view",
} as const;

/** The view settings the filter panel owns, all backed by search params. */
type FilterKey = "only" | "hide" | "suspend" | "animate";

// Handle ids. The layout runs left-to-right, so nodes anchor left and right;
// React Flow's default node only has top/bottom, which sends every edge diving
// out of the bottom and looping back across the graph.
const HANDLE = { target: "t", source: "s" } as const;

type JumpHandler = (section: RuleSection, ruleIndex: number, token?: string) => void;

/** One grant can permit several protocols, so the protocol is part of a rule's identity here. */
function ruleKey(rule: { section: RuleSection; ruleIndex: number; proto?: string }): string {
  return `${rule.section}[${rule.ruleIndex}]:${rule.proto ?? "*"}`;
}

/** `acls` before `grants`, then policy order. */
function compareRules(
  a: { section: RuleSection; ruleIndex: number },
  b: { section: RuleSection; ruleIndex: number },
): number {
  return a.section.localeCompare(b.section) || a.ruleIndex - b.ruleIndex;
}

export function ReachabilityMap({
  nodes: machines,
  policy,
  unsaved = false,
  users,
}: ReachabilityMapProps) {
  // This has only ever been exercised against one real policy. Anything the
  // evaluator chokes on degrades to an empty map with the reason shown, rather
  // than throwing through render and taking the whole ACL page — including the
  // editor holding unsaved changes — down with it.
  const fullEvaluation = useMemo((): AclEvaluation => {
    try {
      return evaluatePolicy(policy, machines);
    } catch (error) {
      return {
        edges: [],
        rules: [],
        subnets: [],
        reachOut: new Map(),
        reachIn: new Map(),
        expansions: new Map(),
        warnings: [
          {
            message: `Could not evaluate this policy: ${
              error instanceof Error ? error.message : String(error)
            }. The editor is unaffected — please report the policy shape that caused this.`,
          },
        ],
      };
    }
  }, [policy, machines]);

  const [searchParams, setSearchParams] = useSearchParams();
  const userView = searchParams.get(PARAM.view) === "users";
  // Everything below works on whichever graph is shown: devices, or users.
  const { nodes, evaluation, members, flowCounts } = useMemo(
    () =>
      userView
        ? aggregateByUser(fullEvaluation, machines, users)
        : {
            nodes: sortByOwner(machines),
            evaluation: fullEvaluation,
            members: null,
            flowCounts: null,
          },
    [userView, fullEvaluation, machines, users],
  );

  const nodeMeta = useMemo(() => {
    const map = new Map<string, NodeVisualMeta>();
    for (const node of nodes) {
      if (isUserNodeId(node.id)) {
        map.set(node.id, {
          kind: "user",
          deviceCount: members?.get(node.id)?.length ?? 0,
          groupKey: "__user__",
        });
      } else if (node.tags.length > 0) {
        const sortedTags = [...node.tags].sort();
        map.set(node.id, {
          kind: "tagged",
          tags: sortedTags,
          groupKey: `tag:${sortedTags.join(",")}`,
        });
      } else {
        map.set(node.id, {
          kind: "device",
          owner: node.user,
          groupKey: `user:${node.user ?? ""}`,
        });
      }
    }
    map.set(INTERNET, { kind: "internet", groupKey: "__pseudo__" });
    for (const subnet of evaluation.subnets) {
      map.set(subnet.id, {
        kind: "subnet",
        unrouted: subnet.routers.length === 0,
        groupKey: "__pseudo__",
      });
    }
    return map;
  }, [nodes, members, evaluation.subnets]);

  const details = useMemo(() => {
    const map = new Map<string, string>();
    for (const node of nodes) {
      const count = members?.get(node.id)?.length;
      map.set(
        node.id,
        count !== undefined
          ? `${count} device${count === 1 ? "" : "s"}`
          : // Tagged devices are owned by their tags, whoever registered them.
            (ownerOf(node) ?? ""),
      );
    }
    return map;
  }, [nodes, members]);

  // Overview-only, and deliberately not in the URL: hovering is transient and
  // must not create history entries.
  const [hovered, setHovered] = useState<string | null>(null);
  // Which flow the cursor is over, so you can see what a click would select.
  const [hoveredEdge, setHoveredEdge] = useState<string | null>(null);
  // Lifted out of FilterPanel so that clicking the canvas can close it.
  const [filterOpen, setFilterOpen] = useState(false);
  const flowRef = useRef<ReactFlowInstance<Node, Edge> | null>(null);
  const layoutRef = useRef<HTMLDivElement | null>(null);
  const colorMode = useColorMode();
  const reducedMotion = usePrefersReducedMotion();
  // Re-measured when the chrome above the map changes size: the unsaved banner
  // and the warnings block are the two things that move it.
  const mapHeight = useAvailableHeight(layoutRef, [unsaved, evaluation.warnings.length]);

  // Selection lives in the URL rather than component state, so the browser's
  // own history gives back/forward for free. See `shouldRevalidate` in
  // overview.tsx — these params must not trigger a loader refetch.
  const knownIds = useMemo(() => {
    const ids = new Set<string>(nodes.map((n) => n.id));
    ids.add(INTERNET);
    for (const subnet of evaluation.subnets) ids.add(subnet.id);
    return ids;
  }, [nodes, evaluation]);

  // A stale or hand-edited id (a machine since deleted, say) falls back to the
  // overview instead of focusing on a node that is not there.
  const nodeParam = searchParams.get(PARAM.node);
  const selectedNode = nodeParam !== null && knownIds.has(nodeParam) ? nodeParam : null;
  // The filter is sticky across history moves. An entry created before the
  // filter was chosen carries no `flow` param, so reading the URL alone would
  // silently reset to "all" on Back. The URL still wins when it has a value,
  // which keeps a shared link honest.
  const [lastFlow, setLastFlow] = useState<Direction>("all");
  const flowParam = searchParams.get(PARAM.flow);
  const direction: Direction = flowParam === "in" || flowParam === "out" ? flowParam : lastFlow;

  const focusOn = (node: string | null, flow: Direction, alsoClearFilter = false) => {
    // Every change of focus is its own history entry, so Back and Forward walk
    // the trail of nodes you inspected. Switching the direction filter is a
    // change of view rather than of subject, so it replaces instead — it would
    // otherwise double the entries for no navigational gain.
    const nodeChanged = (searchParams.get(PARAM.node) ?? null) !== node;

    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        if (node === null) next.delete(PARAM.node);
        else next.set(PARAM.node, node);
        if (flow === "all") next.delete(PARAM.flow);
        else next.set(PARAM.flow, flow);
        if (alsoClearFilter) {
          next.delete(PARAM.only);
          next.delete(PARAM.suspend);
          next.delete(PARAM.hide);
        }
        // Changing the node or the filter invalidates any selected flow: it
        // may not even be drawn in the new view.
        next.delete(PARAM.edge);
        return next;
      },
      // preventScrollReset stops the page jumping to the top on every click.
      { preventScrollReset: true, replace: !nodeChanged },
    );
  };

  const setView = (view: "devices" | "users") => {
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        if (view === "users") next.set(PARAM.view, "users");
        else next.delete(PARAM.view);
        // Node ids differ between the two views.
        for (const param of [PARAM.node, PARAM.edge, PARAM.only, PARAM.hide, PARAM.suspend]) {
          next.delete(param);
        }
        return next;
      },
      { preventScrollReset: true },
    );
  };

  // Opening a rule in the editor PUSHES, unlike the map's own state changes:
  // it is a different view, and Back should land back on the map exactly as it
  // was. The map params ride along untouched so that entry restores them.
  const jumpToRule: JumpHandler = (section, ruleIndex, token) => {
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.set(PARAM.tab, "edit");
        next.set(PARAM.rule, String(ruleIndex));
        if (section === "acls") next.delete(PARAM.section);
        else next.set(PARAM.section, section);
        if (token) next.set(PARAM.token, token);
        else next.delete(PARAM.token);
        return next;
      },
      { preventScrollReset: true },
    );
  };

  const labels = useMemo(() => {
    const map = new Map<string, string>();
    for (const node of nodes) map.set(node.id, node.name);
    map.set(INTERNET, "Internet");
    for (const subnet of evaluation.subnets) map.set(subnet.id, subnet.cidr);
    return map;
  }, [nodes, evaluation]);

  const edgesById = useMemo(() => {
    const map = new Map<string, AclEdge>();
    for (const edge of evaluation.edges) map.set(edgeId(edge), edge);
    return map;
  }, [evaluation]);

  // --- Node filter --------------------------------------------------------
  // An explicit set of chosen nodes, not a live text match: the search box in
  // the picker narrows the list only, so a node stays chosen after the term is
  // cleared. Empty means no filter, which is also what "select all" means.
  const onlyParam = searchParams.get(PARAM.only) ?? "";
  const suspended = searchParams.get(PARAM.suspend) === "1";
  const hideOthers = searchParams.get(PARAM.hide) === "1";
  // Off by default: motion draws the eye, so the idle graph stays still and
  // only what you point at or pick moves. Ticking this runs every line at once,
  // for reading the tailnet's traffic as a whole rather than one flow at a time.
  const animateAll = searchParams.get(PARAM.animate) === "1";

  const chosen = useMemo(
    () => new Set(onlyParam.split(",").filter((id) => id.length > 0)),
    [onlyParam],
  );

  const filterActive = !suspended && chosen.size > 0;

  /**
   * What reads as "in scope", or null when nothing is filtered. The map
   * changes mode at two, and so does the rules panel beside it:
   *
   * - **one chosen** — that machine and everyone it talks to ("its world").
   * - **two or more** — exactly the chosen; their other peers become
   *   background, since the question is now what passes between them.
   */
  const litSet = useMemo(() => {
    if (!filterActive) return null;
    if (chosen.size > 1) return new Set(chosen);
    const ids = new Set(chosen);
    for (const id of chosen) {
      for (const peer of evaluation.reachOut.get(id) ?? []) ids.add(peer);
      for (const peer of evaluation.reachIn.get(id) ?? []) ids.add(peer);
    }
    return ids;
  }, [filterActive, chosen, evaluation]);

  // The node under inspection is always exempt: greying the subject of the view
  // because it was left out of a later selection would be disorienting.
  const isMatch = (id: string) =>
    litSet === null || litSet.has(id) || (selectedNode !== null && id === selectedNode);

  /** Everything the picker can offer, machines first, then the pseudo-nodes. */
  const roster = useMemo(() => {
    const roster: FilterItem[] = nodes.map((node) => {
      const group = isUserNodeId(node.id) ? "Users" : (ownerOf(node) ?? "No owner");
      const detail = details.get(node.id) ?? "";
      return {
        id: node.id,
        label: node.name,
        // The heading already names the owner.
        detail: detail === group ? "" : detail,
        group,
        haystack: [node.name, node.user ?? "", ...node.tags, ...node.ips].join(" ").toLowerCase(),
      };
    });

    const extras: FilterItem[] = [];
    if (evaluation.edges.some((edge) => edge.dst === INTERNET)) {
      extras.push({ id: INTERNET, label: "Internet", detail: "", haystack: "internet" });
    }
    for (const subnet of evaluation.subnets) {
      extras.push({
        id: subnet.id,
        label: subnet.cidr,
        detail: "subnet",
        haystack: (subnet.cidr + " subnet").toLowerCase(),
      });
    }

    return { machines: roster, extras };
  }, [nodes, details, evaluation]);

  const setFilter = (updates: Partial<Record<FilterKey, string | null>>) => {
    // Changing what the map shows drops any selected flow, as changing the
    // node or direction already does: a selection narrows every view to its
    // two ends, greying out the change just asked for. "Animate all flows" is
    // excluded — it draws the same map, differently.
    const changesWhatIsShown = Object.keys(updates).some((key) => key !== "animate");

    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        for (const [key, value] of Object.entries(updates)) {
          const param = PARAM[key as FilterKey];
          if (value === null || value === "") next.delete(param);
          else next.set(param, value);
        }
        if (changesWhatIsShown) next.delete(PARAM.edge);
        return next;
      },
      // A view setting, not a step worth retracing.
      { preventScrollReset: true, replace: true },
    );
  };

  const toggleChosen = (id: string) => {
    const next = new Set(chosen);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setFilter({ only: [...next].join(",") });
  };

  const toggleMany = (ids: string[], selected: boolean) => {
    const next = new Set(chosen);
    for (const id of ids) {
      if (selected) next.add(id);
      else next.delete(id);
    }
    setFilter({ only: [...next].join(",") });
  };

  // One navigation, not two: consecutive setSearchParams calls both build from
  // the same `prev` and the second would drop the first. Memoised because it
  // rides in node data, which the graph memo depends on.
  const inspect = useCallback(
    (id: string) => {
      setSearchParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          const ids = new Set(chosen);
          ids.add(id);
          next.set(PARAM.only, [...ids].join(","));
          next.set(PARAM.node, id);
          // The flow you had open belongs to the view you are leaving.
          next.delete(PARAM.edge);
          return next;
        },
        // A change of subject, so it joins the trail Back walks.
        { preventScrollReset: true },
      );
    },
    [chosen, setSearchParams],
  );

  // --- Selected flow ------------------------------------------------------
  // Read after the filter, since whether a selection still stands depends on
  // it. Kept in the URL because opening a rule unmounts this panel, so local
  // state would not survive coming Back; an id that no longer resolves falls
  // back to no selection.
  const edgeParam = searchParams.get(PARAM.edge);
  const resolvedEdge = edgeParam === null ? null : (edgesById.get(edgeParam) ?? null);

  /**
   * A flow with an end the filter has hidden or greyed is not a selection: it
   * would narrow every view to its two ends on behalf of a line that is not
   * even drawn, dimming the whole map. Reachable by selecting a flow while
   * suspended and then resuming.
   */
  const selectionHidden =
    resolvedEdge !== null && (!isMatch(resolvedEdge.src) || !isMatch(resolvedEdge.dst));
  const selectedEdge = selectionHidden ? null : resolvedEdge;

  // Each direction is its own line now, so a click selects that leg alone and
  // the panel describes exactly it. The return leg is one lane over, and one
  // click away.
  const selectedFlows = useMemo(() => {
    if (selectedEdge === null) return [];
    // The overview draws each leg as its own line, so a click there means
    // exactly the leg clicked. The focused view collapses a two-way pair into
    // ONE line, so clicking it has to mean both — otherwise half the rules go
    // missing. Under a direction filter only one leg is drawn either way.
    if (selectedNode === null || direction !== "all") return [selectedEdge];
    const reverse = edgesById.get(`${selectedEdge.dst}->${selectedEdge.src}`);
    return reverse ? [selectedEdge, reverse] : [selectedEdge];
  }, [selectedEdge, edgesById, selectedNode, direction]);

  const selectedId = selectedEdge === null ? null : edgeId(selectedEdge);

  const selectEdge = (id: string | null) => {
    // Picking a flow is a selection too, so it joins the trail: Back closes
    // the flow and leaves you on the node you were inspecting.
    const changed = (searchParams.get(PARAM.edge) ?? null) !== id;

    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        if (id === null) next.delete(PARAM.edge);
        else next.set(PARAM.edge, id);
        return next;
      },
      { preventScrollReset: true, replace: !changed },
    );
  };

  // Drop it from the URL as well, so suspending the filter later does not
  // resurrect a selection the user has long since moved on from. REPLACE, not
  // push: this is the app correcting its own state rather than the user
  // navigating, and Back must not step into the broken view again.
  useEffect(() => {
    if (!selectionHidden) return;
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.delete(PARAM.edge);
        return next;
      },
      { preventScrollReset: true, replace: true },
    );
  }, [selectionHidden, setSearchParams]);

  const graph = useMemo(() => {
    // Hovering a greyed line previews what clicking it would bring in: its two
    // machines lift out of the grey. Without that the click is a leap — the
    // line runs off to somewhere you cannot see.
    const hoveredFlow = hoveredEdge === null ? null : (edgesById.get(hoveredEdge) ?? null);
    const previewIds =
      hoveredFlow !== null && (!isMatch(hoveredFlow.src) || !isMatch(hoveredFlow.dst))
        ? new Set([hoveredFlow.src, hoveredFlow.dst])
        : null;

    const usesInternet = evaluation.edges.some((e) => e.dst === INTERNET);
    const allIds = [
      ...nodes.map((n) => n.id),
      ...(usesInternet ? [INTERNET] : []),
      ...evaluation.subnets.map((s) => s.id),
    ];

    // --- Overview: everything on a ring ---------------------------------
    if (selectedNode === null) {
      // With nothing selected, the hovered node is the reference point that
      // the direction filter measures from.
      const hoverOut = hovered === null ? [] : (evaluation.reachOut.get(hovered) ?? []);
      const hoverIn = hovered === null ? [] : (evaluation.reachIn.get(hovered) ?? []);
      const neighbours =
        hovered === null
          ? null
          : new Set(
              direction === "out"
                ? hoverOut
                : direction === "in"
                  ? hoverIn
                  : [...hoverOut, ...hoverIn],
            );

      // A clicked flow stays emphasised here too, not just under the cursor,
      // and its two ends read as the conversation the panel is describing.
      const selectedEnds =
        selectedEdge === null ? null : new Set([selectedEdge.src, selectedEdge.dst]);

      // Under a direction filter, only nodes that actually participate in that
      // direction stay connected. Internet is never a source, so it keeps no
      // lines at all in the outbound view. BOTH endpoints must participate,
      // otherwise a line would reappear through its other end.
      const participating = new Set(
        direction === "all"
          ? allIds
          : allIds.filter((id) =>
              direction === "out"
                ? (evaluation.reachOut.get(id)?.length ?? 0) > 0
                : (evaluation.reachIn.get(id)?.length ?? 0) > 0,
            ),
      );

      // Every leg is its own edge, offset onto its own lane, so a two-way pair
      // carries two arrowheads and can be clicked apart rather than stacking
      // invisibly. Hiding drops nodes from the ring so the rest re-pack.
      const ringIds = hideOthers ? allIds.filter(isMatch) : allIds;
      const onRing = new Set(ringIds);
      const { angles, totalUnits } = ringAngles(
        ringIds,
        (id) => nodeMeta.get(id)?.groupKey ?? "__other__",
      );
      const radius = Math.max(220, totalUnits * 30);
      // What hiding would remove from THIS view, counted before it is applied
      // so the control still reports a number while active and can be undone.
      // Zero below two chosen, where hiding would strand a lone box.
      const hideableCount = chosen.size < 2 ? 0 : allIds.length - allIds.filter(isMatch).length;

      /**
       * Which legs belong in this view. With machines chosen, direction is
       * measured FROM them; without one there is no reference point, so it
       * falls back to participation — which is what keeps Internet, never a
       * source, out of the outbound view. At least one end must be chosen
       * either way: a line between two peers is somebody else's conversation.
       */
      const inThisView = (edge: AclEdge) => {
        if (!filterActive) {
          return (
            direction === "all" || (participating.has(edge.src) && participating.has(edge.dst))
          );
        }
        if (direction === "out") return chosen.has(edge.src);
        if (direction === "in") return chosen.has(edge.dst);
        return chosen.has(edge.src) || chosen.has(edge.dst);
      };

      const drawn = evaluation.edges.filter(
        (edge) => onRing.has(edge.src) && onRing.has(edge.dst) && inThisView(edge),
      );

      /**
       * A node belongs here when it has a line drawn — greyed has to mean "no
       * traffic in this view". Participation is the wrong test: an agent that
       * only initiates has no inbound flows of its own yet its leg into a
       * chosen machine is the point, and an outbound-only peer participates
       * inbound elsewhere while nothing is drawn for it here.
       */
      const connected = new Set<string>();
      for (const edge of drawn) {
        connected.add(edge.src);
        connected.add(edge.dst);
      }

      const inView = (id: string) =>
        isMatch(id) &&
        (connected.has(id) ||
          // A machine picked by hand stays lit even when this direction leaves
          // it without lines: it is the subject of the view, not a bystander.
          chosen.has(id) ||
          // Nothing filtered and no direction to measure against, so there is
          // nothing to be outside of — an isolated machine still belongs.
          (!filterActive && direction === "all"));

      const legsPerPair = new Map<string, number>();
      for (const edge of drawn) {
        const key = pairKey(edge.src, edge.dst);
        legsPerPair.set(key, (legsPerPair.get(key) ?? 0) + 1);
      }

      /**
       * Hover lifts what it touches out of the grey — `!inView` is part of the
       * dim, so without this the pointer does nothing at all on a node outside
       * the filter. Far ends come from the lines actually DRAWN: lifting a
       * machine with no visible connection would claim a relationship the map
       * is not showing.
       */
      // The machine a line's direction is measured against, so it can wear the
      // legend's colours. One pick, or — with no filter at all — whatever is
      // under the cursor, so hovering reads the same way as picking. `null`
      // past one pick, where a line can be outbound for one and inbound for
      // another and no single colour is honest.
      const colourRef = filterActive ? (chosen.size === 1 ? [...chosen][0] : null) : hovered;
      const drawnKeys = new Set(drawn.map((edge) => `${edge.src}->${edge.dst}`));

      const hoverEnds = new Set<string>();
      if (hovered !== null) {
        hoverEnds.add(hovered);
        for (const edge of drawn) {
          if (edge.src === hovered) hoverEnds.add(edge.dst);
          else if (edge.dst === hovered) hoverEnds.add(edge.src);
        }
      }

      return {
        hiddenCount: 0,
        // The ring is laid out from its membership and nothing else, so this is
        // the whole of what can move a node here. Notably absent: the direction
        // filter, which restyles lines without touching a single position.
        layoutId: `ring:${ringIds.join(",")}`,
        drawnIds: new Set(drawn.map(edgeId)),
        hideableCount,
        rfEdges: drawn.map((edge): Edge => {
          // Dimmed rather than hidden: still drawn, but unreachable until the
          // filter is cleared or suspended.
          const muted = !isMatch(edge.src) || !isMatch(edge.dst);
          const selected = selectedId === edgeId(edge);
          const underCursor = hoveredEdge === edgeId(edge);
          // A leg is lit when the hovered node is at the end the filter cares
          // about — its source under Outbound, its target under Inbound.
          const underHoveredNode =
            hovered !== null &&
            (direction === "out"
              ? edge.src === hovered
              : direction === "in"
                ? edge.dst === hovered
                : edge.src === hovered || edge.dst === hovered);

          // A picked machine's traffic stays lit, not just while the cursor is
          // on it. Which lines those are falls out of `muted` for free, and so
          // follows the same one-versus-many rule as the panel.
          const lit = underHoveredNode || (filterActive && !muted);

          // Only lines that touch the reference machine have a direction
          // relative to it; with nothing filtered the whole ring is drawn, so
          // most of it does not.
          // `lit` as well, or under a direction filter a line the view is not
          // emphasising would still take a colour and read as a faint stray.
          const touchesRef =
            lit && colourRef !== null && (edge.src === colourRef || edge.dst === colourRef);
          const directionRole: EdgeDirectionRole =
            !touchesRef || muted
              ? "idle"
              : drawnKeys.has(`${edge.dst}->${edge.src}`)
                ? "both"
                : edge.src === colourRef
                  ? "out"
                  : "in";
          const multiplicity = flowCounts?.get(edgeId(edge)) ?? 1;

          return overviewEdge(edge, {
            alwaysAnimate: animateAll,
            ariaLabel: edgeAriaLabel(edge, labels, multiplicity, false),
            badge: multiplicity > 1 ? String(multiplicity) : undefined,
            directionRole,
            hovered: underCursor,
            idle: hovered === null,
            lane: (legsPerPair.get(pairKey(edge.src, edge.dst)) ?? 1) > 1 ? LANE_SPREAD : 0,
            lit,
            multiplicity,
            muted,
            otherHovered: hoveredEdge !== null && !underCursor,
            reducedMotion,
            selected,
            someSelected: selectedId !== null,
            userView,
          });
        }),
        rfNodes: ringIds.map((id, i) => {
          const angle = angles[i];
          const related = hovered === null || id === hovered || (neighbours?.has(id) ?? false);
          const onSelectedFlow = selectedEnds?.has(id) ?? false;
          const preview = (previewIds?.has(id) ?? false) || hoverEnds.has(id);
          return buildNode(
            id,
            labels,
            chosen.has(id) || id === hovered || onSelectedFlow || preview ? "selected" : "idle",
            { x: Math.cos(angle) * radius, y: Math.sin(angle) * radius },
            {
              ariaLabel: nodeAriaLabel(id, labels, nodeMeta.get(id), evaluation),
              dim:
                !preview && (!related || !inView(id) || (selectedEnds !== null && !onSelectedFlow)),
              hovered: hovered === id,
              meta: nodeMeta.get(id),
              onInspect: inspect,
              selectable: !suspended,
            },
          );
        }),
      };
    }

    // --- Focus: only the selection and its direct peers, in lanes -------
    const reachOut = new Set(evaluation.reachOut.get(selectedNode) ?? []);
    const reachIn = new Set(evaluation.reachIn.get(selectedNode) ?? []);

    // Keep each owner's peers adjacent in focus columns, matching ring order.
    const orderIndex = new Map(allIds.map((id, index) => [id, index]));
    const byOrder = (a: string, b: string) =>
      (orderIndex.get(a) ?? Number.MAX_SAFE_INTEGER) -
      (orderIndex.get(b) ?? Number.MAX_SAFE_INTEGER);

    // In a filtered view each lane owns its bidirectional peers outright; in
    // the combined view they sit on the right so an all-to-all policy does not
    // pile every node into a single column.
    const inLane = (ids: string[]) => (hideOthers ? ids.filter(isMatch) : ids);
    const rawRight = (direction === "in" ? [] : [...reachOut]).sort(byOrder);
    const rawLeft = (
      direction === "out"
        ? []
        : direction === "in"
          ? [...reachIn]
          : [...reachIn].filter((id) => !reachOut.has(id))
    ).sort(byOrder);
    const rightLane = inLane(rawRight);
    const leftLane = inLane(rawLeft);

    // Counted from the unfiltered lanes, so it is what hiding WOULD remove.
    // Zero below two chosen machines, where the lanes are all lit by
    // definition — inspecting puts its subject in the filter, and at one
    // machine everyone it talks to is lit alongside it.
    const hideableCount =
      chosen.size < 2 ? 0 : [...rawRight, ...rawLeft].filter((id) => !isMatch(id)).length;

    // Under a filter the view is one-way, so a peer takes that direction's
    // colour even if it also talks back — matching the single arrow drawn.
    const roleOf = (id: string): Role => {
      if (direction === "out") return "out";
      if (direction === "in") return "in";
      return reachOut.has(id) && reachIn.has(id) ? "both" : reachOut.has(id) ? "out" : "in";
    };

    // Picking a flow narrows the view to that one conversation, the same way
    // hovering does on the overview: its two ends stay lit and everything else
    // recedes.
    const litEnds = selectedEdge === null ? null : new Set([selectedEdge.src, selectedEdge.dst]);
    const dimmed = (id: string): boolean => litEnds !== null && !litEnds.has(id);

    const laneNodes = (ids: string[], x: number): Node[] =>
      ids.map((id, i) => {
        const preview = previewIds?.has(id) ?? false;
        return buildNode(
          id,
          labels,
          roleOf(id),
          {
            x,
            // Centre each lane vertically on the selected node.
            y: (i - (ids.length - 1) / 2) * ROW_GAP,
          },
          {
            ariaLabel: nodeAriaLabel(id, labels, nodeMeta.get(id), evaluation),
            dim: !preview && (dimmed(id) || !isMatch(id)),
            meta: nodeMeta.get(id),
            onInspect: inspect,
            selectable: !suspended,
          },
        );
      });

    const visible = new Set([selectedNode, ...rightLane, ...leftLane]);
    const focusEdges = evaluation.edges.filter((e) => {
      if (e.src === selectedNode) return visible.has(e.dst) && direction !== "in";
      if (e.dst === selectedNode) return visible.has(e.src) && direction !== "out";
      return false;
    });

    // Fold the legs of each conversation together. The focused layout is fixed
    // columns with source-on-right, target-on-left anchors, so a return leg
    // drawn as its own edge would leave the peer's right face and wrap all the
    // way back. One line with a head at each end avoids that; the overview,
    // which picks nearest border points, uses real per-leg lanes instead.
    const focusPairs = new Map<
      string,
      { edge: AclEdge; outbound: boolean; inbound: boolean; outCount: number; inCount: number }
    >();
    for (const edge of focusEdges) {
      const key = pairKey(edge.src, edge.dst);
      const outbound = edge.src === selectedNode;
      const count = flowCounts?.get(edgeId(edge)) ?? 1;
      const existing = focusPairs.get(key);
      if (!existing) {
        focusPairs.set(key, {
          edge,
          outbound,
          inbound: !outbound,
          outCount: outbound ? count : 0,
          inCount: outbound ? 0 : count,
        });
        continue;
      }
      // Prefer the outbound leg as the one drawn, so the line runs into a
      // right-lane peer rather than back out of it.
      if (outbound) {
        existing.edge = edge;
        existing.outbound = true;
        existing.outCount = count;
      } else {
        existing.inbound = true;
        existing.inCount = count;
      }
    }

    return {
      hiddenCount: allIds.length - visible.size,
      // Here the direction filter DOES rearrange things — it empties a lane —
      // so the lane contents carry it rather than the filter being named.
      layoutId: `focus:${selectedNode}|${leftLane.join(",")}|${rightLane.join(",")}`,
      // Every leg this view accounts for, not just the one line drawn per
      // conversation: a two-way pair collapses onto its outbound leg, but the
      // return leg is still represented by that line and selecting it is valid.
      drawnIds: new Set(focusEdges.map(edgeId)),
      hideableCount,
      rfNodes: [
        buildNode(
          selectedNode,
          labels,
          "selected",
          { x: 0, y: 0 },
          {
            ariaLabel: nodeAriaLabel(selectedNode, labels, nodeMeta.get(selectedNode), evaluation),
            dim: dimmed(selectedNode),
            interactive: false,
            meta: nodeMeta.get(selectedNode),
          },
        ),
        ...laneNodes(leftLane, -COLUMN_GAP),
        ...laneNodes(rightLane, COLUMN_GAP),
      ],
      rfEdges: [...focusPairs.values()].map(({ edge, outbound, inbound, outCount, inCount }) => {
        const both = outbound && inbound;
        const isSelected = selectedId === edgeId(edge);
        const isHovered = hoveredEdge === edgeId(edge);
        const isMuted = !isMatch(edge.src) || !isMatch(edge.dst);
        const directionRole: EdgeDirectionRole = both ? "both" : outbound ? "out" : "in";
        const multiplicity = Math.max(outCount, inCount, 1);
        const badge = both
          ? outCount > 1 || inCount > 1
            ? outCount === inCount
              ? String(outCount)
              : `${outCount}/${inCount}`
            : undefined
          : multiplicity > 1
            ? String(multiplicity)
            : undefined;

        return buildEdge(edge, {
          alwaysAnimate: animateAll,
          ariaLabel: edgeAriaLabel(edge, labels, multiplicity, both),
          badge,
          directionRole,
          dual: both,
          hovered: isHovered,
          multiplicity,
          muted: isMuted,
          otherHovered: hoveredEdge !== null && !isHovered,
          reducedMotion,
          selected: isSelected,
          someSelected: litEnds !== null,
          userView,
        });
      }),
    };
  }, [
    nodes,
    evaluation,
    labels,
    nodeMeta,
    flowCounts,
    userView,
    reducedMotion,
    selectedNode,
    selectedEdge,
    direction,
    hovered,
    hoveredEdge,
    litSet,
    filterActive,
    suspended,
    chosen,
    hideOthers,
    animateAll,
    edgesById,
    inspect,
  ]);

  const { hiddenCount, layoutId, drawnIds, hideableCount } = graph;

  /**
   * Adds a node to the filter, or takes it out if already in. Membership only
   * — never what merely looks lit, since at one chosen machine its peers are
   * lit too and treating a click on one as "remove" inverts the gesture.
   */
  const clickNode = (id: string) => {
    if (id === selectedNode) return;
    if (suspended) return;
    toggleChosen(id);
  };

  const activateEdge = (id: string) => {
    const flow = edgesById.get(id);
    if (!flow) {
      selectEdge(null);
      return;
    }
    if (!isMatch(flow.src) || !isMatch(flow.dst)) {
      toggleMany([flow.src, flow.dst], true);
      return;
    }
    selectEdge(id);
  };

  // Delegate focus/keyboard from React Flow's own node/edge wrappers so
  // tabbing highlights flows and Enter/Space/i work without a mouse.
  const onCanvasFocus = (event: React.FocusEvent<HTMLDivElement>) => {
    const target = event.target as Element;
    const nodeEl = target.closest(".react-flow__node[data-id]");
    const nodeId = nodeEl?.getAttribute("data-id");
    if (nodeId) {
      if (selectedNode === null) setHovered(nodeId);
      return;
    }
    const edgeEl = target.closest(".react-flow__edge[data-id]");
    const id = edgeEl?.getAttribute("data-id");
    if (id) setHoveredEdge(id);
  };

  const onCanvasBlur = (event: React.FocusEvent<HTMLDivElement>) => {
    const target = event.target as Element;
    const related = event.relatedTarget as Element | null;
    const nodeEl = target.closest(".react-flow__node[data-id]");
    if (nodeEl && related?.closest(".react-flow__node[data-id]") !== nodeEl) {
      if (selectedNode === null) setHovered(null);
    }
    const edgeEl = target.closest(".react-flow__edge[data-id]");
    if (edgeEl && related?.closest(".react-flow__edge[data-id]") !== edgeEl) {
      setHoveredEdge(null);
    }
  };

  const onCanvasKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const target = event.target as Element;
    if (target.matches(".react-flow__node[data-id]")) {
      const id = target.getAttribute("data-id");
      if (!id) return;
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        clickNode(id);
      } else if ((event.key === "i" || event.key === "I") && id !== selectedNode) {
        event.preventDefault();
        inspect(id);
      }
      return;
    }
    if (target.matches(".react-flow__edge[data-id]")) {
      const id = target.getAttribute("data-id");
      if (id && (event.key === "Enter" || event.key === " ")) {
        event.preventDefault();
        activateEdge(id);
      }
    }
  };

  // The other half of the same rule: a selection can survive into a view that
  // does not draw it at all, with both ends still passing the filter, so
  // `isMatch` cannot see it. Post-render, because only the memo knows what it
  // drew — testing against its own output during would be circular.
  useEffect(() => {
    if (selectedId === null || drawnIds.has(selectedId)) return;
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.delete(PARAM.edge);
        return next;
      },
      { preventScrollReset: true, replace: true },
    );
  }, [selectedId, drawnIds, setSearchParams]);
  const [rfNodes, setRfNodes, onNodesChange] = useNodesState<Node>([]);
  const [rfEdges, setRfEdges, onEdgesChange] = useEdgesState<Edge>([]);

  // React Flow writes measured sizes back through onNodesChange, and the
  // floating edges depend on them — handing it a wholesale-new array (as every
  // hover does) discards them and the edges collapse to node centres. Reusing
  // the previous object per id keeps the measurement while style and position
  // update. The key comes from the arrangement the graph produced, not from
  // the inputs that feed it, or a direction change counts as a re-layout.
  const previousLayout = useRef(layoutId);

  useEffect(() => {
    // Only re-position when the layout itself changed (ring ↔ lanes, or a
    // different focus). Otherwise keep where each node currently sits, so a
    // hover — or a node the user dragged to untangle things — does not snap
    // everything back to the generated position.
    const sameLayout = previousLayout.current === layoutId;
    previousLayout.current = layoutId;

    setRfNodes((previous) => {
      const byId = new Map(previous.map((node) => [node.id, node]));
      return graph.rfNodes.map((node) => {
        const existing = byId.get(node.id);
        if (!existing) return node;
        return {
          ...existing,
          ...node,
          measured: existing.measured,
          position: sameLayout ? existing.position : node.position,
        };
      });
    });
    setRfEdges(graph.rfEdges);
  }, [graph, layoutId, setRfNodes, setRfEdges]);

  // Re-frame when the arrangement changes — not when the settings feeding it
  // do, or switching inbound to outbound re-centres a ring that never moved
  // and throws away the user's pan and zoom. `mapHeight` belongs here too:
  // React Flow keeps its viewport transform across a resize, so the canvas
  // being measured after mount would otherwise leave the graph framed for the
  // pre-measurement height.
  useEffect(() => {
    const frame = requestAnimationFrame(() => flowRef.current?.fitView({ padding: FIT_PADDING }));
    return () => cancelAnimationFrame(frame);
  }, [layoutId, mapHeight]);

  /**
   * Back out one level at a time: an open flow first, then the focused node.
   * Shared by Escape and by clicking empty space so the two cannot drift —
   * closing a flow should never cost you the node you were inspecting.
   */
  const stepBack = () => {
    setHovered(null);
    setHoveredEdge(null);
    // Dismiss the picker first and stop there. Clicking away from an open
    // panel is a "close this" gesture, and it should not also cost you the
    // selection you were looking at — a second click does that.
    if (filterOpen) {
      setFilterOpen(false);
      return;
    }
    if (selectedEdge !== null) {
      selectEdge(null);
      return;
    }
    if (selectedNode !== null) {
      // Inspecting is one gesture that sets two things — the focus and the
      // filter membership — so undoing it has to unwind both, or leaving the
      // focused view takes a second Escape to finish what one action started.
      // Only when that machine is all the filter holds: picks made before you
      // inspected are yours, and predate this gesture.
      const inspectPutItThere = chosen.size === 1 && chosen.has(selectedNode);
      focusOn(null, direction, inspectPutItThere);
      return;
    }
    // Last level: the filter itself. Leaving the overview with machines still
    // picked and no way to drop them but the toolbar made the background click
    // feel broken, since every other level answers it.
    if (chosen.size > 0) setFilter({ only: null, suspend: null, hide: null });
  };

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") stepBack();
    };

    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  });

  if (machines.length === 0) {
    return (
      <Empty>
        No machines to map. The map needs machine data — check that you have permission to view
        machines and that Headscale is reachable.
      </Empty>
    );
  }

  if (policy.trim().length === 0) {
    return <Empty>The policy is empty, so nothing is reachable yet.</Empty>;
  }

  return (
    <div className="flex flex-col gap-4 p-4">
      {/*
        Said plainly, because a map that silently showed neither the saved
        policy nor the draft would be worse than either.
      */}
      {unsaved ? (
        <p className="border-warn/40 bg-warn-subtle rounded-md border px-3 py-2 text-xs">
          You have unsaved changes. This map shows the <strong>saved</strong> policy — what
          Headscale is enforcing now. Save to see your edits reflected here.
        </p>
      ) : undefined}

      <div className="flex flex-wrap items-center gap-1">
        <div aria-label="Show" className="mr-2 flex items-center gap-1" role="group">
          {(["devices", "users"] as const).map((value) => (
            <button
              aria-pressed={userView === (value === "users")}
              className={cn(
                "focus-ring rounded-md border px-2.5 py-1 text-xs transition-colors",
                userView === (value === "users")
                  ? "border-line-strong bg-subtle font-medium text-fg"
                  : "border-transparent text-muted hover:bg-hover hover:text-fg",
              )}
              key={value}
              onClick={() => setView(value)}
              type="button"
            >
              {value === "devices" ? "Devices" : "Users"}
            </button>
          ))}
        </div>
        <div aria-label="Flow direction" className="flex items-center gap-1" role="group">
          {(["all", "in", "out"] as const).map((value) => {
            const active = direction === value;
            return (
              <button
                aria-pressed={active}
                className={cn(
                  "focus-ring inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs transition-colors",
                  active
                    ? cn("font-medium", DIRECTION_ACTIVE_CLASS[value])
                    : "border-transparent text-muted hover:bg-hover hover:text-fg",
                )}
                key={value}
                onClick={() => {
                  setLastFlow(value);
                  focusOn(selectedNode, value);
                }}
                type="button"
              >
                {value !== "all" ? (
                  <span
                    aria-hidden="true"
                    className={cn("size-2 rounded-full", DIRECTION_DOT_CLASS[value])}
                  />
                ) : null}
                {value === "all" ? "All flows" : value === "in" ? "Inbound" : "Outbound"}
              </button>
            );
          })}
        </div>
        <span className="text-muted ml-2 text-xs">
          {selectedNode === null
            ? direction === "all"
              ? "Hover or focus a node to highlight its flows, or click to select"
              : `Hover or focus a node to highlight its ${direction === "in" ? "inbound" : "outbound"} flows, or click to select`
            : `Hiding ${hiddenCount} unrelated node${hiddenCount === 1 ? "" : "s"} — click the background to show all`}
        </span>
      </div>

      <div className="flex flex-col gap-3 lg:flex-row" ref={layoutRef}>
        <div
          className="border-line flex-1 overflow-hidden rounded-md border"
          onBlur={onCanvasBlur}
          onFocus={onCanvasFocus}
          onKeyDown={onCanvasKeyDown}
          style={{ height: mapHeight ?? MAP_HEIGHT }}
        >
          <ReactFlow
            className="hp-flow"
            colorMode={colorMode}
            edges={rfEdges}
            edgeTypes={edgeTypes}
            fitView
            fitViewOptions={{ padding: FIT_PADDING }}
            nodes={rfNodes}
            nodesConnectable={false}
            nodeOrigin={NODE_ORIGIN}
            nodeTypes={nodeTypes}
            onEdgesChange={onEdgesChange}
            onInit={(instance) => {
              flowRef.current = instance;
            }}
            onNodesChange={onNodesChange}
            onNodeMouseEnter={(_, node) => {
              if (selectedNode === null) setHovered(node.id);
            }}
            onNodeMouseLeave={() => {
              if (selectedNode === null) setHovered(null);
            }}
            onEdgeClick={(_, edge) => activateEdge(edge.id)}
            onEdgeMouseEnter={(_, edge) => setHoveredEdge(edge.id)}
            onEdgeMouseLeave={() => setHoveredEdge(null)}
            onNodeClick={(_, node) => {
              setHovered(null);
              clickNode(node.id);
            }}
            onPaneClick={stepBack}
          >
            <FlowMarkers />
            <Background />
            <Controls showInteractive={false} />
            <Panel className="pointer-events-none" position="top-left">
              <div className="flex items-start gap-1.5">
                <FilterPanel
                  animateAll={animateAll}
                  chosen={chosen}
                  extras={roster.extras}
                  machines={roster.machines}
                  onChange={setFilter}
                  onOpenChange={setFilterOpen}
                  onToggle={toggleChosen}
                  onToggleMany={toggleMany}
                  open={filterOpen}
                  reducedMotion={reducedMotion}
                  suspended={suspended}
                />
                <IconButton
                  active={filterActive}
                  disabled={chosen.size === 0}
                  label={
                    chosen.size === 0
                      ? "Nothing is filtered yet"
                      : suspended
                        ? "Resume the filter"
                        : "Suspend the filter, keeping the selection"
                  }
                  onClick={() => setFilter({ suspend: suspended ? null : "1" })}
                  pressed={filterActive}
                >
                  {suspended ? (
                    <ToggleLeft className="size-3.5" />
                  ) : (
                    <ToggleRight className="size-3.5" />
                  )}
                </IconButton>
                <IconButton
                  active={!hideOthers && hideableCount > 0}
                  disabled={hideableCount === 0 && !hideOthers}
                  label={
                    chosen.size < 2
                      ? "Select two or more machines to hide the others"
                      : suspended
                        ? "Resume the filter to hide the others"
                        : hideOthers
                          ? "Show every machine again"
                          : `Hide the ${hideableCount} machine${hideableCount === 1 ? "" : "s"} outside the filter`
                  }
                  onClick={() => setFilter({ hide: hideOthers ? null : "1" })}
                  pressed={hideOthers}
                >
                  {hideOthers ? <EyeOff className="size-3.5" /> : <Eye className="size-3.5" />}
                </IconButton>
                <IconButton
                  disabled={chosen.size === 0}
                  label={
                    chosen.size === 0 ? "Nothing is filtered yet" : "Clear the filter and show all"
                  }
                  onClick={() => setFilter({ only: null, suspend: null, hide: null })}
                >
                  <FunnelX className="size-3.5" />
                </IconButton>
              </div>
            </Panel>
            <MapLegend userView={userView} />
          </ReactFlow>
        </div>

        <aside
          className="border-line shrink-0 overflow-y-auto rounded-md border p-3 lg:w-80"
          style={{ maxHeight: mapHeight ?? MAP_HEIGHT }}
        >
          <Summary
            // Suspending has to reach the panel too, or the canvas un-greys
            // the machines outside the filter while the column beside it goes
            // on describing only the chosen ones. An empty set here is what
            // "no filter" means everywhere else.
            chosen={filterActive ? chosen : EMPTY_SET}
            direction={direction}
            isVisible={isMatch}
            jumpDisabled={unsaved}
            onJump={jumpToRule}
            flows={selectedFlows}
            evaluation={evaluation}
            labels={labels}
            nodes={nodes}
            onClearEdge={() => selectEdge(null)}
            selected={selectedNode}
          />
        </aside>
      </div>

      {evaluation.warnings.length > 0 ? (
        <div className="border-warn/40 bg-warn-subtle rounded-md border p-3 text-sm">
          <div className="mb-1 flex items-center gap-2 font-medium">
            <CircleAlert className="size-4" />
            <span>
              {evaluation.warnings.length} policy warning
              {evaluation.warnings.length === 1 ? "" : "s"}
            </span>
          </div>
          <ul className="text-muted space-y-0.5">
            {evaluation.warnings.map((warning) => (
              <li
                className="flex items-start gap-1.5"
                key={`${warning.section ?? "-"}:${warning.ruleIndex ?? "-"}:${warning.message}`}
              >
                <span className="flex-1">{warning.message}</span>
                {/*
                  Only rule-scoped warnings can be located. A parse failure has
                  no rule to jump to, so it gets no affordance rather than one
                  that goes nowhere.
                */}
                {warning.ruleIndex !== undefined ? (
                  <JumpToRule
                    disabled={unsaved}
                    onJump={jumpToRule}
                    ruleIndex={warning.ruleIndex}
                    section={warning.section ?? "acls"}
                    token={warning.token}
                  />
                ) : undefined}
              </li>
            ))}
          </ul>
        </div>
      ) : undefined}
    </div>
  );
}

// --- Custom markers, node, edges -------------------------------------------

interface NodeVisualMeta {
  kind: NodeKind;
  owner?: string;
  tags?: string[];
  deviceCount?: number;
  unrouted?: boolean;
  groupKey: string;
}

interface FlowNodeData extends Record<string, unknown> {
  label: string;
  kind: NodeKind;
  role: Role;
  dim: boolean;
  hovered?: boolean;
  interactive: boolean;
  selectable: boolean;
  owner?: string;
  tags?: string[];
  deviceCount?: number;
  unrouted?: boolean;
  onInspect?: (id: string) => void;
}

type FlowRfNode = Node<FlowNodeData, "flow">;

interface FlowEdgeData extends Record<string, unknown> {
  lane?: number;
  badge?: string;
  showBadgeAtRest?: boolean;
  colour: string;
  dual?: boolean;
  streaming: boolean;
  emphasised: boolean;
  dimmed: boolean;
}

type FlowRfEdge = Edge<FlowEdgeData>;

const FLOW_MARKERS = [
  { id: MARKER_ID.out, colour: ACCENT.out, hollow: false, size: 9 },
  { id: MARKER_ID.in, colour: ACCENT.in, hollow: true, size: 9 },
  { id: MARKER_ID.both, colour: ACCENT.both, hollow: false, size: 9 },
  { id: MARKER_ID.selected, colour: ACCENT.selected, hollow: false, size: 9 },
  { id: MARKER_ID.selectedOpen, colour: ACCENT.selected, hollow: true, size: 9 },
  { id: MARKER_ID.idle, colour: ACCENT.idle, hollow: false, size: 8 },
] as const;

// Fixed userSpaceOnUse markers keep arrowheads constant across stroke widths
// and let static string IDs reference CSS --hp-* tokens natively.
function FlowMarkers() {
  return (
    <svg
      aria-hidden="true"
      className="pointer-events-none absolute size-0 overflow-hidden"
      focusable="false"
    >
      <defs>
        {FLOW_MARKERS.map(({ id, colour, hollow, size }) => (
          <marker
            id={id}
            key={id}
            markerHeight={size}
            markerUnits="userSpaceOnUse"
            markerWidth={size}
            orient="auto-start-reverse"
            refX="8.5"
            refY="5"
            viewBox="0 0 10 10"
          >
            {hollow ? (
              <path
                d="M 1.5 1.8 L 8.2 5 L 1.5 8.2 Z"
                fill="var(--hp-canvas)"
                stroke={colour}
                strokeLinejoin="round"
                strokeWidth="1.5"
              />
            ) : (
              <path d="M 1 1.5 L 8.5 5 L 1 8.5 Z" fill={colour} />
            )}
          </marker>
        ))}
      </defs>
    </svg>
  );
}

const NODE_ROLE_CLASSES: Record<
  Role,
  { border: string; surface: string; icon: string; rail: string }
> = {
  idle: {
    border: "border border-line-strong",
    surface: "bg-surface group-hover:bg-hover",
    icon: "text-muted",
    rail: "border-l-muted",
  },
  selected: {
    border: "border-2 border-accent",
    surface: "bg-accent-subtle",
    icon: "text-accent",
    rail: "border-l-accent",
  },
  out: {
    border: "border-[1.5px] border-ok",
    surface: "bg-surface group-hover:bg-hover",
    icon: "text-ok",
    rail: "border-l-ok",
  },
  in: {
    border: "border-[1.5px] border-warn",
    surface: "bg-surface group-hover:bg-hover",
    icon: "text-warn",
    rail: "border-l-warn",
  },
  both: {
    border: "border-[1.5px] border-flow-both",
    surface: "bg-surface group-hover:bg-hover",
    icon: "text-flow-both",
    rail: "border-l-flow-both",
  },
};

function NodeKindIcon({ kind, className }: { kind: NodeKind; className?: string }) {
  switch (kind) {
    case "user":
      return <User aria-hidden="true" className={className} />;
    case "tagged":
      return <Tag aria-hidden="true" className={className} />;
    case "internet":
      return <Globe aria-hidden="true" className={className} />;
    case "subnet":
      return <Network aria-hidden="true" className={className} />;
    default:
      return <Monitor aria-hidden="true" className={className} />;
  }
}

function FlowNode({ id, data }: NodeProps<FlowRfNode>) {
  const {
    label,
    kind,
    role,
    dim,
    hovered = false,
    interactive,
    selectable,
    owner,
    tags = [],
    deviceCount,
    unrouted = false,
    onInspect,
  } = data;

  const anchor = { background: "transparent", border: "none", width: 1, height: 1 };
  const styles = NODE_ROLE_CLASSES[role];
  const isPseudoNode = kind === "internet" || kind === "subnet";

  const surfaceClass =
    role === "selected"
      ? styles.surface
      : isPseudoNode
        ? "bg-subtle group-hover:bg-hover"
        : styles.surface;

  const borderClass = isPseudoNode
    ? cn(
        "border-[1.5px] border-dashed",
        role === "idle" ? (unrouted ? "border-warn" : "border-line-strong") : styles.border,
      )
    : kind === "user" && role === "idle"
      ? "border-[1.5px] border-line-strong"
      : styles.border;

  const shapeClass =
    kind === "internet"
      ? "rounded-full px-3 py-1.5"
      : kind === "tagged"
        ? cn("rounded-md border-l-[3px] px-2.5 py-1.5", styles.rail)
        : kind === "user"
          ? "rounded-lg px-3 py-2"
          : "rounded-lg px-2.5 py-1.5";

  const widthClass =
    kind === "user"
      ? "min-w-[152px] max-w-[224px]"
      : kind === "internet"
        ? "min-w-[104px]"
        : "min-w-[132px] max-w-[216px]";

  const firstTag = tags[0];
  const extraTags = tags.length > 1 ? tags.length - 1 : 0;

  return (
    <div
      className={cn(
        "group relative",
        interactive === false || selectable === false ? "cursor-default" : "cursor-pointer",
      )}
      style={{ pointerEvents: interactive === false ? ("none" as const) : undefined }}
      title={selectable === false ? "Toggle the filter back on to select machines" : undefined}
    >
      <div
        className={cn(
          "relative flex flex-col gap-0.5 text-fg transition-[opacity,background-color,border-color] duration-100",
          surfaceClass,
          borderClass,
          shapeClass,
          widthClass,
          hovered && role === "idle" && "border-accent bg-hover",
          dim && !hovered
            ? "opacity-[0.28] group-hover:opacity-100 group-focus-within:opacity-100"
            : "opacity-100",
        )}
      >
        <Handle id={HANDLE.target} position={Position.Left} style={anchor} type="target" />
        <Handle id={HANDLE.source} position={Position.Right} style={anchor} type="source" />

        <div className="flex items-center gap-1.5">
          <NodeKindIcon className={cn("size-3.5 shrink-0", styles.icon)} kind={kind} />
          <span
            className={cn(
              "min-w-0 flex-1 truncate",
              kind === "user"
                ? "text-sm font-semibold"
                : kind === "subnet"
                  ? "font-mono text-xs font-medium"
                  : "text-xs font-medium",
            )}
          >
            {label}
          </span>
          {kind === "user" && typeof deviceCount === "number" ? (
            <span
              className="border-line bg-subtle text-muted inline-flex h-[18px] shrink-0 items-center rounded-sm border px-1.5 text-[11px] font-medium tabular-nums"
              title={`${deviceCount} ${deviceCount === 1 ? "device" : "devices"}`}
            >
              {deviceCount}
            </span>
          ) : null}
        </div>

        {kind === "tagged" && firstTag ? (
          <div className="flex items-center gap-1 pl-5">
            <span className="border-line bg-subtle text-muted inline-flex h-4 max-w-[140px] items-center truncate rounded-sm border px-1 font-mono text-[10px] leading-none">
              {firstTag}
            </span>
            {extraTags > 0 ? (
              <span className="text-muted text-[10px] tabular-nums">+{extraTags}</span>
            ) : null}
          </div>
        ) : kind === "device" && owner ? (
          <span className="text-muted truncate pl-5 text-[11px] leading-tight">{owner}</span>
        ) : kind === "subnet" && unrouted ? (
          <span className="text-warn flex items-center gap-1 pl-5 text-[10px] leading-tight">
            <AlertTriangle aria-hidden="true" className="size-3 shrink-0" />
            No approved router
          </span>
        ) : null}
      </div>

      {/* Kept in tab order (opacity/pointer-events instead of hidden) and
          outside the dimmed box so keyboard and pointer users can inspect any node. */}
      {onInspect ? (
        <button
          aria-label={`Inspect ${label}`}
          className={cn(
            "hp-inspect-btn focus-ring pointer-events-none absolute -top-2.5 -right-2.5 flex size-5 items-center justify-center rounded-md border opacity-0 transition-opacity duration-100",
            "border-line-strong bg-raised text-muted hover:bg-hover hover:text-fg",
            "group-hover:pointer-events-auto group-hover:opacity-100",
            "group-focus-within:pointer-events-auto group-focus-within:opacity-100",
            "focus-visible:pointer-events-auto focus-visible:opacity-100",
          )}
          onClick={(event) => {
            event.stopPropagation();
            onInspect(id);
          }}
          title={`Inspect ${label}`}
          type="button"
        >
          <Focus aria-hidden="true" className="size-3" />
        </button>
      ) : undefined}
    </div>
  );
}

const nodeTypes = { flow: FlowNode };

/**
 * Where the line joining two node centres crosses the border of `node`. Gives
 * each overview edge the shortest possible run between two boxes, instead of
 * anchoring it to a fixed handle and sweeping around.
 */
function nodeCentre(node: InternalNode<Node>) {
  return {
    x: node.internals.positionAbsolute.x + (node.measured?.width ?? 0) / 2,
    y: node.internals.positionAbsolute.y + (node.measured?.height ?? 0) / 2,
  };
}

/**
 * Where the line towards `other` leaves this node's box, with the lane offset
 * applied FIRST — post-shifting a point already on the boundary slides it
 * along and often back inside, burying the arrowhead. Walks from the offset
 * point out to the first edge crossed (slab method), so the result is on the
 * boundary whatever the lane.
 */
function borderPoint(
  node: InternalNode<Node>,
  other: InternalNode<Node>,
  offset: { x: number; y: number } = { x: 0, y: 0 },
) {
  const halfW = (node.measured?.width ?? 0) / 2;
  const halfH = (node.measured?.height ?? 0) / 2;
  const centre = nodeCentre(node);
  const target = nodeCentre(other);

  // Before measurement both boxes are 0×0; fall back to the centre.
  if (halfW === 0 || halfH === 0) return { x: centre.x + offset.x, y: centre.y + offset.y };

  const dx = target.x - centre.x;
  const dy = target.y - centre.y;
  const length = Math.hypot(dx, dy);
  if (length === 0) return { x: centre.x + offset.x, y: centre.y + offset.y };

  const ux = dx / length;
  const uy = dy / length;
  const toVerticalEdge =
    ux === 0 ? Number.POSITIVE_INFINITY : (Math.sign(ux) * halfW - offset.x) / ux;
  const toHorizontalEdge =
    uy === 0 ? Number.POSITIVE_INFINITY : (Math.sign(uy) * halfH - offset.y) / uy;
  const t = Math.max(0, Math.min(toVerticalEdge, toHorizontalEdge));

  return { x: centre.x + offset.x + ux * t, y: centre.y + offset.y + uy * t };
}

function MultiplicityBadge({
  x,
  y,
  label,
  colour,
  emphasised,
}: {
  x: number;
  y: number;
  label: string;
  colour: string;
  emphasised: boolean;
}) {
  return (
    <EdgeLabelRenderer>
      <div
        aria-hidden="true"
        className="bg-surface text-fg pointer-events-none absolute rounded-sm border px-1 py-px font-mono text-[10px] leading-tight font-medium tabular-nums"
        style={{
          borderColor: emphasised ? colour : "var(--hp-line-strong)",
          transform: `translate(-50%, -50%) translate(${x}px, ${y}px)`,
        }}
      >
        {label}
      </div>
    </EdgeLabelRenderer>
  );
}

function FloatingEdge({ id, source, target, style, markerEnd, data }: EdgeProps<FlowRfEdge>) {
  const sourceNode = useInternalNode(source);
  const targetNode = useInternalNode(target);
  if (!sourceNode || !targetNode) return null;

  const lane = typeof data?.lane === "number" ? data.lane : 0;
  const normal = perpendicular(nodeCentre(sourceNode), nodeCentre(targetNode));
  const offset = { x: normal.x * lane, y: normal.y * lane };

  const from = borderPoint(sourceNode, targetNode, offset);
  const to = borderPoint(targetNode, sourceNode, offset);
  const [path] = getStraightPath({
    sourceX: from.x,
    sourceY: from.y,
    targetX: to.x,
    targetY: to.y,
  });

  // 42% along source->target keeps opposite lanes of a two-way pair clear of each other.
  const labelX = from.x + (to.x - from.x) * 0.42;
  const labelY = from.y + (to.y - from.y) * 0.42;
  const showBadge =
    Boolean(data?.badge) &&
    !data?.dimmed &&
    (Boolean(data?.emphasised) || Boolean(data?.showBadgeAtRest));

  return (
    <>
      <BaseEdge
        className={data?.streaming ? "hp-edge-stream" : undefined}
        id={id}
        interactionWidth={lane === 0 ? undefined : LANE_INTERACTION}
        markerEnd={markerEnd}
        path={path}
        style={style}
      />
      {showBadge && data?.badge ? (
        <MultiplicityBadge
          colour={data.colour}
          emphasised={data.emphasised}
          label={data.badge}
          x={labelX}
          y={labelY}
        />
      ) : null}
    </>
  );
}

/** Unit vector at right angles to the line from `from` to `to`. */
function perpendicular(
  from: { x: number; y: number },
  to: { x: number; y: number },
): { x: number; y: number } {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const length = Math.hypot(dx, dy) || 1;
  return { x: -dy / length, y: dx / length };
}

/** Focus-view bezier edge: handles both one-way and two-way flows with reduced-motion streaming and multiplicity badges. */
function FocusEdge({
  id,
  sourceX,
  sourceY,
  sourcePosition,
  targetX,
  targetY,
  targetPosition,
  markerEnd,
  markerStart,
  style,
  data,
  interactionWidth,
}: EdgeProps<FlowRfEdge>) {
  const [path, labelX, labelY] = getBezierPath({
    sourceX,
    sourceY,
    sourcePosition,
    targetX,
    targetY,
    targetPosition,
  });

  const dual = data?.dual === true;
  const streaming = data?.streaming === true;
  const width = typeof style?.strokeWidth === "number" ? style.strokeWidth : 2;
  const colour = String(style?.stroke ?? ACCENT.both);
  const opacity = typeof style?.opacity === "number" ? style.opacity : 1;

  const towards = Math.sign(targetX - sourceX) || 1;
  const inset = Math.abs(targetX - sourceX) > ARROW_LENGTH * 3 ? ARROW_LENGTH * towards : 0;
  const [streamPath] = getBezierPath({
    sourceX: sourceX + inset,
    sourceY,
    sourcePosition,
    targetX: targetX - inset,
    targetY,
    targetPosition,
  });

  const normal = perpendicular({ x: sourceX, y: sourceY }, { x: targetX, y: targetY });
  const streamStroke = Math.min(width, 2);
  const spread = streamStroke / 2 + 0.75;
  const dx = normal.x * spread;
  const dy = normal.y * spread;

  const showBadge =
    Boolean(data?.badge) &&
    !data?.dimmed &&
    (Boolean(data?.emphasised) || Boolean(data?.showBadgeAtRest));

  return (
    <>
      <BaseEdge
        className={!dual && streaming ? "hp-edge-stream" : undefined}
        id={id}
        interactionWidth={interactionWidth}
        markerEnd={markerEnd}
        markerStart={markerStart}
        path={path}
        style={dual && streaming ? { ...style, stroke: "transparent" } : style}
      />
      {dual && streaming ? (
        <>
          <path
            className="hp-edge-stream pointer-events-none"
            d={streamPath}
            fill="none"
            opacity={opacity}
            stroke={colour}
            strokeDasharray="6 4"
            strokeWidth={streamStroke}
            style={{ transform: `translate(${dx}px, ${dy}px)` }}
          />
          <path
            className="hp-edge-stream-reverse pointer-events-none"
            d={streamPath}
            fill="none"
            opacity={opacity}
            stroke={colour}
            strokeDasharray="6 4"
            strokeWidth={streamStroke}
            style={{ transform: `translate(${-dx}px, ${-dy}px)` }}
          />
        </>
      ) : null}
      {showBadge && data?.badge ? (
        <MultiplicityBadge
          colour={colour}
          emphasised={Boolean(data?.emphasised)}
          label={data.badge}
          x={labelX}
          y={labelY}
        />
      ) : null}
    </>
  );
}

const edgeTypes = { floating: FloatingEdge, focus: FocusEdge };

// --- Right-hand summary ----------------------------------------------------

interface SummaryProps {
  direction: Direction;
  /** The filter, which decides both what this describes and how. */
  chosen: Set<string>;
  /** Whether a peer survives the node filter, so the lists match the canvas. */
  isVisible: (id: string) => boolean;
  /** Jumping is unavailable while the buffer and the saved policy disagree. */
  jumpDisabled: boolean;
  onJump: JumpHandler;
  /** Every leg of the selected conversation — one entry, or two if two-way. */
  flows: AclEdge[];
  evaluation: AclEvaluation;
  labels: Map<string, string>;
  nodes: AclNode[];
  selected: string | null;
  onClearEdge: () => void;
}

/**
 * Follows the filter and changes mode at two, as the greying does. One
 * machine: everything it talks to — a single machine has no "between", so the
 * panel would empty at the moment you picked something. Two or more: only what
 * passes between them.
 */
function Summary({
  chosen,
  direction,
  isVisible,
  jumpDisabled,
  onJump,
  flows,
  evaluation,
  labels,
  nodes,
  selected,
  onClearEdge,
}: SummaryProps) {
  if (flows.length > 0) {
    return (
      <EdgeSummary
        evaluation={evaluation}
        selected={selected}
        jumpDisabled={jumpDisabled}
        flows={flows}
        labels={labels}
        onClose={onClearEdge}
        onJump={onJump}
      />
    );
  }

  if (chosen.size > 1) {
    return (
      <BetweenSummary
        chosen={chosen}
        direction={direction}
        evaluation={evaluation}
        jumpDisabled={jumpDisabled}
        labels={labels}
        onJump={onJump}
        selected={selected}
      />
    );
  }

  // With exactly one machine chosen it is the subject, whether it got there by
  // a click or by being inspected. `selected` is the fallback for a hand-made
  // URL that focuses a node without filtering it.
  const subject = chosen.size === 1 ? [...chosen][0] : selected;

  if (!subject) {
    return (
      <p className="text-muted text-sm">
        Select a node to see which rules apply to it, or an edge to see what permits that flow.
      </p>
    );
  }

  return (
    <NodeSummary
      direction={direction}
      evaluation={evaluation}
      isVisible={isVisible}
      jumpDisabled={jumpDisabled}
      labels={labels}
      nodes={nodes}
      onJump={onJump}
      selected={subject}
    />
  );
}

interface NodeSummaryProps {
  direction: Direction;
  evaluation: AclEvaluation;
  isVisible: (id: string) => boolean;
  jumpDisabled: boolean;
  labels: Map<string, string>;
  nodes: AclNode[];
  onJump: JumpHandler;
  selected: string;
}

function NodeSummary({
  direction,
  evaluation,
  isVisible,
  jumpDisabled,
  labels,
  nodes,
  onJump,
  selected,
}: NodeSummaryProps) {
  const node = nodes.find((n) => n.id === selected);
  // The panel lists exactly what the map is drawing, so the direction filter
  // applies here too — otherwise "Inbound" shows one thing on the canvas and
  // another in the rules beside it.
  const allOutbound = direction === "in" ? [] : groupByRule(evaluation.edges, selected, "out");
  const allInbound = direction === "out" ? [] : groupByRule(evaluation.edges, selected, "in");

  const surviving = (groups: RuleGrouping[]) =>
    groups.filter((group) => group.peers.some(isVisible));
  const outbound = surviving(allOutbound);
  const inbound = surviving(allInbound);
  // Nothing left to show, but the node is not isolated — its peers are simply
  // filtered out. Saying "isolated" here would be a lie.
  const hiddenByFilter =
    outbound.length === 0 && inbound.length === 0 && allOutbound.length + allInbound.length > 0;

  return (
    <div className="flex flex-col gap-3 text-sm">
      <div>
        <h3 className="font-medium break-words">{labels.get(selected) ?? selected}</h3>
        <p className="text-muted text-xs">
          {node && isUserNodeId(node.id) ? "User" : undefined}
          {node?.user && !isUserNodeId(node.id) ? `Owned by ${node.user}` : undefined}
          {node?.user && node.tags.length > 0 ? " · " : undefined}
          {node && node.tags.length > 0 ? node.tags.join(", ") : undefined}
          {!node ? "Not a machine" : undefined}
        </p>
        <p className="text-muted mt-1 text-xs">
          Reaches {evaluation.reachOut.get(selected)?.length ?? 0} · reached by{" "}
          {evaluation.reachIn.get(selected)?.length ?? 0}
        </p>
      </div>

      <RuleGroup
        isVisible={isVisible}
        jumpDisabled={jumpDisabled}
        onJump={onJump}
        accent={ACCENT.out}
        groups={outbound}
        labels={labels}
        peerLabel="To"
        title="Outbound rules"
      />
      <RuleGroup
        isVisible={isVisible}
        jumpDisabled={jumpDisabled}
        onJump={onJump}
        accent={ACCENT.in}
        groups={inbound}
        labels={labels}
        peerLabel="From"
        title="Inbound rules"
      />

      {outbound.length === 0 && inbound.length === 0 ? (
        <p className="text-muted text-xs">
          {hiddenByFilter
            ? "Every machine this node talks to is filtered out."
            : direction === "all"
              ? "No rule mentions this node — it is isolated."
              : `No ${direction === "in" ? "inbound" : "outbound"} rule applies to this node.`}
        </p>
      ) : undefined}
    </div>
  );
}

interface FlowGrouping {
  src: string;
  dst: string;
  rules: { section: RuleSection; ruleIndex: number; ports: PortRange[]; proto?: string }[];
}

/**
 * Traffic permitted between the chosen machines, one entry per direction of
 * each conversation. Grouped by flow, not by rule: rule-first repeated a pair
 * once per rule, and again within a card for each dst alias that reached it.
 * `focus` narrows to one machine's own conversations, for the inspect view.
 */
function groupBetween(
  edges: AclEdge[],
  chosen: Set<string>,
  focus: string | null,
  direction: Direction,
): FlowGrouping[] {
  const flows: FlowGrouping[] = [];

  for (const edge of edges) {
    if (!chosen.has(edge.src) || !chosen.has(edge.dst)) continue;
    if (focus !== null) {
      if (direction === "out" && edge.src !== focus) continue;
      if (direction === "in" && edge.dst !== focus) continue;
      if (edge.src !== focus && edge.dst !== focus) continue;
    }

    // One row per rule, even where the rule reaches this flow through several
    // dst aliases: the ports merge and the row would otherwise repeat.
    const byRule = new Map<string, FlowGrouping["rules"][number]>();
    for (const rule of edge.rules) {
      const key = ruleKey(rule);
      const entry = byRule.get(key) ?? {
        section: rule.section,
        ruleIndex: rule.ruleIndex,
        ports: [],
        proto: rule.proto,
      };
      for (const port of rule.ports) {
        if (!entry.ports.some((p) => p.start === port.start && p.end === port.end)) {
          entry.ports.push(port);
        }
      }
      byRule.set(key, entry);
    }

    flows.push({
      src: edge.src,
      dst: edge.dst,
      rules: [...byRule.values()].sort(compareRules),
    });
  }

  return flows;
}

function BetweenSummary({
  chosen,
  direction,
  evaluation,
  jumpDisabled,
  labels,
  onJump,
  selected,
}: {
  chosen: Set<string>;
  direction: Direction;
  evaluation: AclEvaluation;
  jumpDisabled: boolean;
  labels: Map<string, string>;
  onJump: JumpHandler;
  /** The machine being inspected, if any — the reference for the narrowing. */
  selected: string | null;
}) {
  const name = (id: string) => labels.get(id) ?? id;
  const flows = groupBetween(evaluation.edges, chosen, selected, direction);

  // Both legs of one conversation sit together, so a two-way pair reads as a
  // pair instead of turning up twice in unrelated places down the column.
  const pairName = (flow: FlowGrouping) => [name(flow.src), name(flow.dst)].sort().join(" ");
  const ordered = [...flows].sort(
    (a, b) => pairName(a).localeCompare(pairName(b)) || name(a.src).localeCompare(name(b.src)),
  );

  return (
    <div className="flex flex-col gap-3 text-sm">
      <div>
        <h3 className="font-medium">{chosen.size} machines selected</h3>
        <p className="text-muted text-xs">{[...chosen].map(name).join(", ")}</p>
      </div>

      {ordered.length === 0 ? (
        // Said out loud, because the map is still full of lines: those run to
        // machines outside the selection, and a blank column here would read
        // as the panel having broken rather than as an answer.
        <p className="text-muted text-xs">
          {selected
            ? `No policy connects ${name(selected)} to the other selected machines.`
            : "No policy connects the selected machines. Their traffic all goes elsewhere — remove one to see what it talks to."}
        </p>
      ) : (
        <div>
          <h4 className="mb-1 flex items-center gap-1.5 text-xs font-medium">
            <span className="size-2 rounded-full" style={{ background: ACCENT.selected }} />
            {selected ? `Flows with ${name(selected)}` : "Flows between them"}
            <span className="text-muted">({ordered.length})</span>
          </h4>
          <ul className="divide-line divide-y">
            {ordered.map((flow) => {
              // Direction only means something against a reference point, so
              // the rails stay neutral in the overview, where none exists.
              const accent =
                selected === null
                  ? ACCENT.selected
                  : flow.src === selected
                    ? ACCENT.out
                    : ACCENT.in;

              return (
                <li
                  className="border-l-2 py-2 pl-2.5 text-xs"
                  key={`${flow.src}->${flow.dst}`}
                  style={{ borderColor: accent }}
                >
                  <p className="text-fg break-words">
                    {name(flow.src)} <span className="text-muted">→</span> {name(flow.dst)}
                  </p>
                  {/* Its rules in succession underneath, which is the shape of
                      the question: this flow, permitted by these. */}
                  <ul className="mt-1 space-y-1">
                    {flow.rules.map((rule) => (
                      <li className="flex items-center gap-2" key={ruleKey(rule)}>
                        <RuleBadge index={rule.ruleIndex} section={rule.section} />
                        <span className="text-muted ml-auto truncate font-mono">
                          {rule.proto ?? "any"} · {summarisePorts(rule.ports)}
                        </span>
                        <JumpToRule
                          disabled={jumpDisabled}
                          onJump={onJump}
                          ruleIndex={rule.ruleIndex}
                          section={rule.section}
                        />
                      </li>
                    ))}
                  </ul>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </div>
  );
}

interface RuleGroupProps {
  accent: string;
  isVisible: (id: string) => boolean;
  jumpDisabled: boolean;
  onJump: JumpHandler;
  groups: RuleGrouping[];
  labels: Map<string, string>;
  /** Prefixes the resolved machines: "To" for outbound, "From" for inbound. */
  peerLabel: string;
  title: string;
}

function RuleGroup({
  accent,
  groups,
  isVisible,
  jumpDisabled,
  labels,
  onJump,
  peerLabel,
  title,
}: RuleGroupProps) {
  // The panel lists what the canvas is showing, so a filtered-out peer drops
  // out of the rule that mentions it — and a rule left describing nobody drops
  // out entirely.
  const visible = groups
    .map((group) => ({ ...group, peers: group.peers.filter(isVisible) }))
    .filter((group) => group.peers.length > 0);

  if (visible.length === 0) return null;

  return (
    <div>
      <h4 className="mb-1 flex items-center gap-1.5 text-xs font-medium">
        <span className="size-2 rounded-full" style={{ background: accent }} />
        {title}
        <span className="text-muted">({visible.length})</span>
      </h4>
      {/*
        A rail instead of a box. Six boxed cards in a narrow column is 24 border
        segments all competing with the text; one tinted left edge per row plus
        a shared hairline reads as a single list — and the tint carries the
        direction, which otherwise lives only in the header that scrolls away.
        The rule's own src → dst text is deliberately absent here: when scanning
        many rules it was noise, and the magnifying glass goes to the source.
      */}
      <ul className="divide-line divide-y">
        {visible.map((group) => (
          <li
            className="border-l-2 py-2 pl-2.5 text-xs"
            key={ruleKey(group)}
            style={{ borderColor: accent }}
          >
            <div className="flex items-center gap-2">
              <RuleBadge index={group.ruleIndex} section={group.section} />
              <span className="text-muted ml-auto truncate font-mono">
                {group.proto ?? "any"} · {summarisePorts(group.ports)}
              </span>
              <JumpToRule
                disabled={jumpDisabled}
                onJump={onJump}
                ruleIndex={group.ruleIndex}
                section={group.section}
              />
            </div>
            <PeerList label={peerLabel} names={group.peers.map((id) => labels.get(id) ?? id)} />
          </li>
        ))}
      </ul>
    </div>
  );
}

interface EdgeSummaryProps {
  flows: AclEdge[];
  /** The focused node, so direction can be stated relative to it. */
  selected: string | null;
  jumpDisabled: boolean;
  onJump: JumpHandler;
  evaluation: AclEvaluation;
  labels: Map<string, string>;
  onClose: () => void;
}

function EdgeSummary({
  evaluation,
  flows,
  jumpDisabled,
  labels,
  onJump,
  onClose,
  selected,
}: EdgeSummaryProps) {
  const name = (id: string) => labels.get(id) ?? id;
  const [first] = flows;
  const twoWay = flows.length > 1;

  // Direction only means something relative to a node. In the focused view
  // that is the node being inspected, so a leg leaving it is outbound and
  // takes the same emerald the map and the node summary use. The overview has
  // no such reference point, so both legs stay neutral there.
  const accentFor = (flow: AclEdge) =>
    selected === null ? ACCENT.selected : flow.src === selected ? ACCENT.out : ACCENT.in;

  return (
    <div className="text-sm">
      <div className="mb-2 flex items-start justify-between gap-2">
        <span className="font-medium break-words">
          {name(first.src)} {twoWay ? "↔" : "→"} {name(first.dst)}
        </span>
        <button
          aria-label="Close flow details"
          className="focus-ring text-muted hover:bg-hover hover:text-fg rounded p-0.5"
          onClick={onClose}
          type="button"
        >
          <X className="size-4" />
        </button>
      </div>

      {/*
        One section per direction. Rules can exist both ways between the same
        pair, and which way a rule runs is the whole question — so each section
        states its own source → destination rather than relying on the header,
        which cannot describe both at once.
      */}
      {flows.map((flow) => (
        <div className="mb-3 last:mb-0" key={edgeId(flow)}>
          {twoWay ? (
            <h4 className="text-muted mb-1 flex items-center gap-1.5 font-mono text-xs break-words">
              <span
                className="size-2 shrink-0 rounded-full"
                style={{ background: accentFor(flow) }}
              />
              {name(flow.src)} → {name(flow.dst)}
            </h4>
          ) : undefined}
          <ul className="divide-line divide-y">
            {mergeFlowRules(flow.rules).map((rule) => {
              const source = evaluation.rules.find(
                (r) => r.section === rule.section && r.index === rule.ruleIndex,
              );
              return (
                <li
                  className="border-l-2 py-2 pl-2.5 text-xs"
                  key={ruleKey(rule)}
                  style={{ borderColor: accentFor(flow) }}
                >
                  <div className="flex items-center gap-2">
                    <RuleBadge index={rule.ruleIndex} section={rule.section} />
                    {/*
                      Protocol only. This card lists the ports in full below,
                      and `summarisePorts` prints values rather than a count at
                      three or fewer — so a short rule said "any · 9200, 9300,
                      9980" and then said it again two lines down.
                    */}
                    <span className="text-muted ml-auto truncate font-mono">
                      {rule.proto ?? "any"}
                    </span>
                    <JumpToRule
                      disabled={jumpDisabled}
                      onJump={onJump}
                      ruleIndex={rule.ruleIndex}
                      section={rule.section}
                    />
                  </div>
                  {/*
                    Endpoints as the policy writes them — but only the dst
                    tokens that actually matched this flow. Printing the rule's
                    whole dst list buried the card in destinations belonging to
                    other pairs.
                  */}
                  {source ? (
                    <p className="text-muted mt-1 font-mono break-words">
                      {source.src.join(", ")} → {rule.dstAliases.join(", ")}
                    </p>
                  ) : undefined}
                  <PortList ports={rule.ports} />
                </li>
              );
            })}
          </ul>
          {isSubnetNodeId(flow.dst) ? (
            <p className="text-muted mt-2 text-xs">
              {subnetRoutersFor(evaluation, flow.dst).length > 0
                ? `Routed by ${subnetRoutersFor(evaluation, flow.dst).map(name).join(", ")}`
                : "No machine advertises an approved route covering this subnet."}
            </p>
          ) : undefined}
        </div>
      ))}
    </div>
  );
}

function subnetRoutersFor(evaluation: AclEvaluation, id: string): string[] {
  return evaluation.subnets.find((subnet) => subnet.id === id)?.routers ?? [];
}

interface FlowRule {
  section: RuleSection;
  ruleIndex: number;
  proto?: string;
  ports: PortRange[];
  dstAliases: string[];
}

/**
 * One card per rule, not per matched destination. A rule naming several dsts
 * that all resolve to the same machine produced a separate identical-looking
 * card for each; the ports and matched tokens belong together.
 */
function mergeFlowRules(rules: EdgeRule[]): FlowRule[] {
  const byIndex = new Map<string, FlowRule>();

  for (const rule of rules) {
    const key = ruleKey(rule);
    const existing = byIndex.get(key);
    if (existing) {
      existing.ports.push(...rule.ports);
      if (!existing.dstAliases.includes(rule.dstAlias)) existing.dstAliases.push(rule.dstAlias);
    } else {
      byIndex.set(key, {
        section: rule.section,
        ruleIndex: rule.ruleIndex,
        proto: rule.proto,
        ports: [...rule.ports],
        dstAliases: [rule.dstAlias],
      });
    }
  }

  return [...byIndex.values()].sort(compareRules);
}

/**
 * The ports a flow permits: the payload of the card, so it takes the
 * full-strength colour. Capped by token count rather than by lines, since how
 * many fit on a line depends on the panel width.
 */
function PortList({ ports }: { ports: PortRange[] }) {
  const [expanded, setExpanded] = useState(false);
  const tokens = portTokens(ports);
  const limit = 8;
  const hidden = tokens.length - limit;
  const shown = expanded || hidden <= 0 ? tokens : tokens.slice(0, limit);

  if (tokens.length === 0) return null;

  return (
    <p className="text-fg mt-1 font-mono break-words">
      {shown.join(", ")}
      {hidden > 0 ? (
        <button
          className="focus-ring text-muted hover:text-fg ml-1 rounded font-sans underline underline-offset-2"
          onClick={() => setExpanded((current) => !current)}
          type="button"
        >
          {expanded ? "show less" : `+${hidden} more`}
        </button>
      ) : undefined}
    </p>
  );
}

/**
 * Open this rule in the editor. Icon only, and it sits on the card's header
 * line — the label was identical on every card, so spelling it out added a
 * whole row of repeated text per rule.
 */
function JumpToRule({
  disabled,
  onJump,
  ruleIndex,
  section,
  token,
}: {
  disabled?: boolean;
  onJump: JumpHandler;
  ruleIndex: number;
  section: RuleSection;
  token?: string;
}) {
  // Rendered as a plain icon rather than a disabled <button>: the tooltip's
  // own trigger is a button (so nesting one would be invalid), and a natively
  // disabled control often swallows the hover that would explain itself.
  if (disabled) {
    return (
      <Tooltip content="Save or discard the ACL to use this tool">
        <span
          aria-disabled="true"
          aria-label="Show in the policy file — save or discard first"
          className="text-faint shrink-0 cursor-not-allowed rounded p-1"
        >
          <Search className="size-3.5" />
        </span>
      </Tooltip>
    );
  }

  return (
    <button
      aria-label={`Show ${section}[${ruleIndex}] in the policy file`}
      className={cn("focus-ring shrink-0 rounded p-1 text-muted", "hover:bg-hover hover:text-fg")}
      onClick={() => onJump(section, ruleIndex, token)}
      title="Show this rule in the policy file"
      type="button"
    >
      <Search className="size-3.5" />
    </button>
  );
}

/**
 * A square icon control that keeps its explanation when disabled. Uses `title`
 * rather than `~/components/tooltip`, whose trigger is itself a button; the
 * disabled form is a span, since a disabled button swallows the hover that
 * would explain why.
 */
function IconButton({
  active = false,
  children,
  disabled = false,
  label,
  onClick,
  pressed,
}: {
  /** On, in the switch sense: tinted so the state reads without the tooltip. */
  active?: boolean;
  children: React.ReactNode;
  disabled?: boolean;
  label: string;
  onClick: () => void;
  pressed?: boolean;
}) {
  const shell = cn(
    "pointer-events-auto flex items-center rounded-md p-1.5",
    active
      ? "border border-accent/60 bg-accent-subtle text-accent"
      : "border-overlay bg-raised/95 shadow-overlay",
  );

  if (disabled) {
    return (
      <span aria-disabled className={cn(shell, "text-faint")} title={label}>
        {children}
      </span>
    );
  }

  return (
    <button
      aria-label={label}
      aria-pressed={pressed}
      className={cn("focus-ring", shell, active ? "hover:bg-accent/20" : "hover:bg-hover")}
      onClick={onClick}
      title={label}
      type="button"
    >
      {children}
    </button>
  );
}

interface FilterItem {
  id: string;
  label: string;
  /** Owner and tags, shown under the name to tell similar machines apart. */
  detail: string;
  /** Owner heading in the picker; absent for the Internet and subnets. */
  group?: string;
  /** Pre-lowercased name, owner, tags and addresses, for the search box. */
  haystack: string;
}

/** Clear of the canvas edge, so the panel never runs flush into the border. */
const PANEL_EDGE_GAP = 24;

/**
 * Drag the bottom-right corner to grow the picker. Right and down only: the
 * panel is anchored top-left, so the other way would have to move it. Floored
 * at its natural size (captured on the first drag) and ceilinged at the canvas
 * edge. Not persisted — a scratch adjustment for one search.
 */
function usePanelResize() {
  const ref = useRef<HTMLDivElement>(null);
  const natural = useRef<{ width: number; height: number } | null>(null);
  const [size, setSize] = useState<{ width: number; height: number } | null>(null);

  const onResizeStart = (event: React.PointerEvent<HTMLElement>) => {
    const panel = ref.current;
    if (!panel) return;
    event.preventDefault();
    // Or the canvas beneath treats it as a background click and steps back.
    event.stopPropagation();

    const start = panel.getBoundingClientRect();
    // Before the first drag the panel is at its natural size, so this is the
    // smallest it can honestly go.
    natural.current ??= { width: start.width, height: start.height };
    const min = natural.current;

    const canvas = panel.closest(".react-flow")?.getBoundingClientRect();
    const maxWidth = canvas ? canvas.right - start.left - PANEL_EDGE_GAP : Number.POSITIVE_INFINITY;
    const maxHeight = canvas
      ? canvas.bottom - start.top - PANEL_EDGE_GAP
      : Number.POSITIVE_INFINITY;

    const handle = event.currentTarget;
    const startX = event.clientX;
    const startY = event.clientY;
    // Capture, so a fast drag that outruns the 12px handle keeps resizing
    // instead of dropping the gesture over the canvas.
    handle.setPointerCapture(event.pointerId);

    const clamp = (value: number, low: number, high: number) =>
      Math.max(low, Math.min(value, high));

    const onMove = (move: PointerEvent) => {
      setSize({
        width: clamp(start.width + (move.clientX - startX), min.width, maxWidth),
        height: clamp(start.height + (move.clientY - startY), min.height, maxHeight),
      });
    };

    const onUp = () => {
      // Only if it is still held: the browser releases implicitly, and calling
      // this on a pointer it no longer has throws NotFoundError — which would
      // abort the handler before the listeners came off and leave the panel
      // resizing after the button was let go.
      if (handle.hasPointerCapture(event.pointerId)) {
        handle.releasePointerCapture(event.pointerId);
      }
      handle.removeEventListener("pointermove", onMove);
      handle.removeEventListener("pointerup", onUp);
      // A cancelled gesture (a touch turning into a scroll, the tab losing the
      // pointer) never sends pointerup, so without this the listeners stay.
      handle.removeEventListener("pointercancel", onUp);
    };

    handle.addEventListener("pointermove", onMove);
    handle.addEventListener("pointerup", onUp);
    handle.addEventListener("pointercancel", onUp);
  };

  return { size, onResizeStart, ref };
}

interface FilterPanelProps {
  machines: FilterItem[];
  extras: FilterItem[];
  chosen: Set<string>;
  animateAll: boolean;
  reducedMotion: boolean;
  suspended: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onToggle: (id: string) => void;
  /** Tick or untick a whole set at once — every search hit, in practice. */
  onToggleMany: (ids: string[], selected: boolean) => void;
  onChange: (updates: Partial<Record<FilterKey, string | null>>) => void;
}

function FilterPanel({
  machines,
  extras,
  chosen,
  animateAll,
  reducedMotion,
  suspended,
  open,
  onOpenChange,
  onToggle,
  onToggleMany,
  onChange,
}: FilterPanelProps) {
  const [search, setSearch] = useState("");
  const { size, onResizeStart, ref: panelRef } = usePanelResize();

  const term = search.trim().toLowerCase();
  const matches = (item: FilterItem) => term.length === 0 || item.haystack.includes(term);
  const unchosen = (items: FilterItem[]) =>
    items.filter((item) => !chosen.has(item.id) && matches(item));

  // Everything the term matches, chosen or not — a hit is a hit, and the ticked
  // ones are pinned to the top of the list whether or not they match. With no
  // term there is nothing to act on in bulk: "select all" over the whole roster
  // is the same as choosing nothing, which is already the default.
  const hits = term.length === 0 ? [] : [...machines, ...extras].filter(matches);
  const allHitsChosen = hits.length > 0 && hits.every((item) => chosen.has(item.id));

  // Chosen items ignore the search and pin to the top, or ticking one and then
  // retyping would hide it with no way to untick it.
  const picked = [...machines, ...extras].filter((item) => chosen.has(item.id));
  const restMachines = unchosen(machines);
  const restExtras = unchosen(extras);

  const row = (item: FilterItem) => (
    <label
      className="hover:bg-hover flex cursor-pointer items-start gap-2 rounded px-1 py-0.5"
      key={item.id}
    >
      <input
        checked={chosen.has(item.id)}
        className="mt-0.5"
        onChange={() => onToggle(item.id)}
        type="checkbox"
      />
      <span className="min-w-0">
        <span className="block truncate">{item.label}</span>
        {item.detail ? (
          <span className="text-muted block truncate text-[11px]">{item.detail}</span>
        ) : undefined}
      </span>
    </label>
  );

  if (!open) {
    return (
      <button
        aria-expanded={false}
        className={cn(
          "focus-ring pointer-events-auto flex items-center gap-1.5 rounded-md px-2 py-1 text-xs",
          "border-overlay bg-raised/95 shadow-overlay hover:bg-hover",
        )}
        onClick={() => onOpenChange(true)}
        type="button"
      >
        <ListFilter className="size-3.5" />
        Filter
        {chosen.size > 0 ? (
          <span className={cn("rounded px-1", suspended ? "text-muted" : "text-accent")}>
            {chosen.size}
          </span>
        ) : undefined}
      </button>
    );
  }

  return (
    <div
      className={cn(
        "pointer-events-auto relative flex flex-col gap-1.5 rounded-lg p-2 text-xs",
        "border-overlay bg-raised/95 shadow-overlay",
        size === null ? "w-max min-w-60 max-w-md" : undefined,
      )}
      onClick={(event) => event.stopPropagation()}
      ref={panelRef}
      style={size ?? undefined}
    >
      <div className="flex items-center gap-1.5">
        <Search className="text-muted size-3.5 shrink-0" />
        <input
          aria-label="Search machines"
          className="placeholder:text-faint min-w-0 flex-1 bg-transparent outline-none"
          onChange={(event) => setSearch(event.target.value)}
          placeholder="Name, tag, owner or IP"
          value={search}
        />
        {/* Clears the term first and closes only once there is nothing to
            clear. Sitting inside the search field it reads as the field's own
            clear button, so closing the whole panel on the first press loses
            work the user was in the middle of. Same progressive dismissal as
            the background click, which closes this panel before it touches the
            selection behind it. */}
        <button
          aria-label={search.length > 0 ? "Clear the search" : "Close the filter"}
          className="focus-ring text-muted hover:text-fg shrink-0 rounded p-0.5"
          onClick={() => {
            if (search.length > 0) setSearch("");
            else onOpenChange(false);
          }}
          title={search.length > 0 ? "Clear the search" : "Close the filter"}
          type="button"
        >
          <X className="size-3.5" />
        </button>
      </div>

      {hits.length > 0 ? (
        <div className="text-muted flex items-center justify-between gap-2 text-[11px]">
          <span>
            {hits.length} {hits.length === 1 ? "match" : "matches"}
          </span>
          {/* One call, not a loop of single toggles: each of those would read
              the same stale `chosen` and only the last would survive. */}
          <button
            className="hover:text-fg rounded underline underline-offset-2"
            onClick={() =>
              onToggleMany(
                hits.map((item) => item.id),
                !allHitsChosen,
              )
            }
            type="button"
          >
            {allHitsChosen ? "deselect all" : "select all"}
          </button>
        </div>
      ) : undefined}

      {/* Capped until resized, then it takes whatever the drag gave it — the
          list is the only part worth growing. `min-h-0` or a flex child
          refuses to shrink below its content and the panel overflows.
          20rem holds eight rows of name-plus-tags with room for a group
          heading, which is enough to compare machines without scrolling. */}
      <div className={cn("overflow-y-auto", size === null ? "max-h-80" : "min-h-0 flex-1")}>
        {picked.length > 0 ? (
          <>
            <p className="text-muted px-1 py-0.5 text-[11px]">Selected ({picked.length})</p>
            {picked.map(row)}
            <hr className="border-line my-1" />
          </>
        ) : undefined}

        {restMachines.map((item, i) => (
          <Fragment key={item.id}>
            {item.group !== restMachines[i - 1]?.group ? (
              <div className="text-muted flex items-center justify-between gap-2 px-1 pt-1.5 pb-0.5 text-[11px]">
                <span className="truncate">{item.group}</span>
                <button
                  className="hover:text-fg rounded underline underline-offset-2"
                  onClick={() =>
                    onToggleMany(
                      machines.filter((other) => other.group === item.group).map((m) => m.id),
                      true,
                    )
                  }
                  type="button"
                >
                  select all
                </button>
              </div>
            ) : undefined}
            {row(item)}
          </Fragment>
        ))}

        {restExtras.length > 0 ? (
          <>
            <p className="text-muted px-1 py-0.5 text-[11px]">Internet &amp; subnets</p>
            {restExtras.map(row)}
          </>
        ) : undefined}

        {picked.length === 0 && restMachines.length === 0 && restExtras.length === 0 ? (
          <p className="text-muted px-1 py-1">Nothing matches “{search}”.</p>
        ) : undefined}
      </div>

      <div className="border-line flex items-center justify-between gap-2 border-t pt-1.5">
        {/* Says so plainly: suspended is the state in which none of the filter
            controls below do anything, and a bare count does not hint at it.
            Suspending and clearing themselves live in the toolbar now. */}
        <span className="text-muted">
          {chosen.size === 0
            ? "Showing all"
            : suspended
              ? `${chosen.size} selected · suspended`
              : `${chosen.size} selected`}
        </span>
      </div>

      <div className="text-muted flex flex-col gap-0.5">
        <label
          className={cn(
            "flex items-center gap-1.5",
            reducedMotion ? "cursor-not-allowed opacity-60" : "cursor-pointer",
          )}
          title={
            reducedMotion
              ? "Disabled by reduced motion preference"
              : "Keep every line moving, not just the ones you point at or pick"
          }
        >
          <input
            checked={!reducedMotion && animateAll}
            disabled={reducedMotion}
            onChange={(event) => onChange({ animate: event.target.checked ? "1" : null })}
            type="checkbox"
          />
          Animate all flows
        </label>
        {reducedMotion ? (
          <span className="text-faint pl-5 text-[10px]">Disabled by reduced motion preference</span>
        ) : null}
      </div>

      {/*
        Two hairlines in the corner, the conventional grip. A button rather
        than a div so it is focusable and announced; the pointer handler does
        the work, and there is nothing for a plain activation to do.
      */}
      <button
        aria-label="Resize the filter panel"
        className={cn(
          "absolute right-0.5 bottom-0.5 size-3 cursor-nwse-resize rounded-xs",
          "border-line-strong border-r-2 border-b-2 opacity-40 hover:opacity-80",
        )}
        onPointerDown={onResizeStart}
        title="Drag to resize"
        type="button"
      />
    </div>
  );
}

/** A fixed anchor to scan down: every card starts with its rule id. */
function RuleBadge({ index, section }: { index: number; section: RuleSection }) {
  return (
    <span
      className={cn("shrink-0 rounded px-1.5 py-0.5 font-mono text-[11px]", "bg-subtle text-muted")}
    >
      {section}[{index}]
    </span>
  );
}

/**
 * The machines a rule resolved to, labelled with the direction so they are not
 * confused with the rule's own src → dst aliases directly above. Capped,
 * because one wildcard rule would otherwise dump the whole tailnet into the
 * panel.
 */
function PeerList({ label, names }: { label: string; names: string[] }) {
  const [expanded, setExpanded] = useState(false);
  const limit = 3;
  const hidden = names.length - limit;
  const shown = expanded || hidden <= 0 ? names : names.slice(0, limit);

  return (
    <p className="mt-1 break-words">
      {/*
        Machines carry the full-strength colour and ports stay muted monospace,
        so the two kinds of value in a card are told apart at a glance rather
        than read.
      */}
      <span className="text-muted">{label} </span>
      <span className="text-fg">{shown.join(", ")}</span>
      {hidden > 0 ? (
        <button
          className="focus-ring text-muted hover:text-fg ml-1 rounded underline underline-offset-2"
          onClick={() => setExpanded((current) => !current)}
          type="button"
        >
          {expanded ? "show less" : `+${hidden} more`}
        </button>
      ) : undefined}
    </p>
  );
}

// --- Helpers ---------------------------------------------------------------

interface EdgeStyleInput {
  directionRole: EdgeDirectionRole;
  selected: boolean;
  hovered: boolean;
  lit: boolean;
  muted: boolean;
  idle: boolean;
  otherHovered: boolean;
  someSelected: boolean;
  multiplicity: number;
  dual: boolean;
  alwaysAnimate: boolean;
  reducedMotion: boolean;
  userView: boolean;
  focusMode: boolean;
}

function multiplicityStrokeWidth(
  multiplicity: number,
  state: { hovered: boolean; selected: boolean; lit: boolean; idle: boolean },
): number {
  const tier = multiplicity >= 5 ? 2 : multiplicity >= 2 ? 1 : 0;
  if (state.hovered || state.selected) return [2.75, 3.0, 3.75][tier];
  if (state.lit) return [2.25, 2.5, 3.25][tier];
  if (state.idle) return [1.25, 1.75, 2.25][tier];
  return [1.5, 2.0, 2.75][tier];
}

function markerForEdge(directionRole: EdgeDirectionRole, useSelected: boolean): string {
  if (useSelected) {
    return directionRole === "in" ? MARKER_ID.selectedOpen : MARKER_ID.selected;
  }
  switch (directionRole) {
    case "out":
      return MARKER_ID.out;
    case "in":
      return MARKER_ID.in;
    case "both":
      return MARKER_ID.both;
    default:
      return MARKER_ID.idle;
  }
}

function resolveEdgePresentation(input: EdgeStyleInput) {
  const emphasised = input.selected || input.hovered || input.lit;
  const colour = input.selected
    ? ACCENT.selected
    : input.directionRole !== "idle"
      ? ACCENT[input.directionRole]
      : emphasised
        ? ACCENT.selected
        : ACCENT.idle;

  const strokeWidth = multiplicityStrokeWidth(input.multiplicity, {
    hovered: input.hovered,
    selected: input.selected,
    lit: input.lit,
    idle: input.idle && !emphasised,
  });

  const opacity = input.muted
    ? input.hovered || input.lit
      ? 0.75
      : DIMMED_EDGE_OPACITY
    : input.hovered
      ? 1
      : input.otherHovered
        ? 0.12
        : input.selected
          ? 1
          : input.someSelected
            ? input.focusMode
              ? 0.1
              : 0.12
            : input.lit
              ? 0.95
              : input.focusMode
                ? 0.8
                : input.idle
                  ? input.userView
                    ? 0.8
                    : 0.65
                  : 0.12;

  const streaming = !input.reducedMotion && (input.alwaysAnimate || emphasised);
  // Static edges stay solid so dashes never clash with dashed off-mesh borders.
  const strokeDasharray = streaming && !input.dual ? "6 4" : undefined;
  const markerId = markerForEdge(
    input.directionRole,
    input.selected || (emphasised && input.directionRole === "idle"),
  );
  const dimmed = input.muted || input.otherHovered || input.someSelected;

  return {
    colour,
    streaming,
    emphasised,
    dimmed,
    markerEnd: markerId,
    markerStart: input.dual ? markerId : undefined,
    style: {
      stroke: colour,
      strokeWidth,
      strokeDasharray,
      opacity,
      cursor: "pointer",
      transition: "opacity 120ms ease, stroke-width 120ms ease",
    },
  };
}

interface OverviewEdgeState {
  alwaysAnimate: boolean;
  ariaLabel: string;
  badge?: string;
  directionRole: EdgeDirectionRole;
  lane: number;
  hovered: boolean;
  idle: boolean;
  lit: boolean;
  multiplicity: number;
  otherHovered: boolean;
  reducedMotion: boolean;
  selected: boolean;
  someSelected: boolean;
  muted: boolean;
  userView: boolean;
}

/** One overview line: straight, between the nearest points on each box. */
function overviewEdge(edge: AclEdge, state: OverviewEdgeState): FlowRfEdge {
  const pres = resolveEdgePresentation({
    alwaysAnimate: state.alwaysAnimate,
    directionRole: state.directionRole,
    dual: false,
    focusMode: false,
    hovered: state.hovered,
    idle: state.idle,
    lit: state.lit,
    multiplicity: state.multiplicity,
    muted: state.muted,
    otherHovered: state.otherHovered,
    reducedMotion: state.reducedMotion,
    selected: state.selected,
    someSelected: state.someSelected,
    userView: state.userView,
  });

  return {
    id: edgeId(edge),
    source: edge.src,
    target: edge.dst,
    type: "floating",
    sourceHandle: HANDLE.source,
    targetHandle: HANDLE.target,
    ariaLabel: state.ariaLabel,
    markerEnd: pres.markerEnd,
    data: {
      badge: state.badge,
      colour: pres.colour,
      dimmed: pres.dimmed,
      emphasised: pres.emphasised,
      lane: state.lane,
      showBadgeAtRest: state.userView,
      streaming: pres.streaming,
    },
    style: pres.style,
  };
}

interface RuleGrouping {
  section: RuleSection;
  ruleIndex: number;
  peers: string[];
  ports: PortRange[];
  proto?: string;
}

/** Collapse the edges touching `selected` into one entry per rule. */
function groupByRule(edges: AclEdge[], selected: string, dir: "out" | "in"): RuleGrouping[] {
  const grouped = new Map<string, RuleGrouping & { peerSet: Set<string> }>();

  for (const edge of edges) {
    const matches = dir === "out" ? edge.src === selected : edge.dst === selected;
    if (!matches) continue;
    const peer = dir === "out" ? edge.dst : edge.src;

    for (const rule of edge.rules) {
      const key = ruleKey(rule);
      const entry = grouped.get(key) ?? {
        section: rule.section,
        ruleIndex: rule.ruleIndex,
        peers: [],
        peerSet: new Set<string>(),
        ports: [],
        proto: rule.proto,
      };
      entry.peerSet.add(peer);
      for (const port of rule.ports) {
        if (!entry.ports.some((p) => p.start === port.start && p.end === port.end)) {
          entry.ports.push(port);
        }
      }
      grouped.set(key, entry);
    }
  }

  return [...grouped.values()]
    .map(({ peerSet, ...entry }) => ({ ...entry, peers: [...peerSet] }))
    .sort(compareRules);
}

interface NodeOptions {
  ariaLabel?: string;
  dim?: boolean;
  hovered?: boolean;
  interactive?: boolean;
  meta?: NodeVisualMeta;
  selectable?: boolean;
  onInspect?: (id: string) => void;
}

function buildNode(
  id: string,
  labels: Map<string, string>,
  role: Role,
  position: { x: number; y: number },
  {
    ariaLabel,
    dim = false,
    hovered = false,
    interactive = true,
    meta,
    selectable = true,
    onInspect,
  }: NodeOptions = {},
): FlowRfNode {
  return {
    id,
    position,
    type: "flow",
    ariaLabel,
    style: interactive ? undefined : { pointerEvents: "none" },
    data: {
      deviceCount: meta?.deviceCount,
      dim,
      hovered,
      interactive,
      kind: meta?.kind ?? "device",
      label: labels.get(id) ?? id,
      onInspect,
      owner: meta?.owner,
      role,
      selectable,
      tags: meta?.tags,
      unrouted: meta?.unrouted,
    },
  };
}

interface FocusEdgeStyle {
  alwaysAnimate: boolean;
  ariaLabel: string;
  badge?: string;
  directionRole: EdgeDirectionRole;
  dual: boolean;
  hovered: boolean;
  multiplicity: number;
  muted: boolean;
  otherHovered: boolean;
  reducedMotion: boolean;
  selected: boolean;
  someSelected: boolean;
  userView: boolean;
}

function buildEdge(edge: AclEdge, state: FocusEdgeStyle): FlowRfEdge {
  const pres = resolveEdgePresentation({
    alwaysAnimate: state.alwaysAnimate,
    directionRole: state.directionRole,
    dual: state.dual,
    focusMode: true,
    hovered: state.hovered,
    idle: false,
    lit: false,
    multiplicity: state.multiplicity,
    muted: state.muted,
    otherHovered: state.otherHovered,
    reducedMotion: state.reducedMotion,
    selected: state.selected,
    someSelected: state.someSelected,
    userView: state.userView,
  });

  return {
    id: edgeId(edge),
    source: edge.src,
    target: edge.dst,
    sourceHandle: HANDLE.source,
    targetHandle: HANDLE.target,
    type: "focus",
    ariaLabel: state.ariaLabel,
    markerEnd: pres.markerEnd,
    markerStart: pres.markerStart,
    data: {
      badge: state.badge,
      colour: pres.colour,
      dimmed: pres.dimmed,
      dual: state.dual,
      emphasised: pres.emphasised,
      showBadgeAtRest: state.userView,
      streaming: pres.streaming,
    },
    style: pres.style,
  };
}

/** Inserts a small angular gap at owner/group boundaries so related nodes cluster on the ring. */
function ringAngles(ids: string[], groupKeyOf: (id: string) => string) {
  if (ids.length === 0) return { angles: [] as number[], totalUnits: 0 };
  const groups = ids.map(groupKeyOf);
  const distinct = new Set(groups).size;
  const gap = distinct > 1 ? 0.5 : 0;
  const offsets: number[] = [];
  let cursor = 0;
  for (let i = 0; i < ids.length; i++) {
    if (i > 0 && groups[i] !== groups[i - 1]) cursor += gap;
    offsets.push(cursor);
    cursor += 1;
  }
  if (distinct > 1 && groups[0] !== groups[groups.length - 1]) cursor += gap;
  const angles = offsets.map((offset) => (offset / cursor) * 2 * Math.PI - Math.PI / 2);
  return { angles, totalUnits: cursor };
}

function nodeAriaLabel(
  id: string,
  labels: Map<string, string>,
  meta: NodeVisualMeta | undefined,
  evaluation: AclEvaluation,
): string {
  const name = labels.get(id) ?? id;
  const outCount = evaluation.reachOut.get(id)?.length ?? 0;
  const inCount = evaluation.reachIn.get(id)?.length ?? 0;
  const parts = [name];

  switch (meta?.kind) {
    case "user":
      parts.push(
        `user with ${meta.deviceCount ?? 0} ${meta.deviceCount === 1 ? "device" : "devices"}`,
      );
      break;
    case "tagged":
      parts.push(`tagged device (${(meta.tags ?? []).join(", ")})`);
      break;
    case "internet":
      parts.push("off-mesh destination");
      break;
    case "subnet":
      parts.push(meta.unrouted ? "off-mesh subnet, no approved router" : "off-mesh subnet");
      break;
    default:
      parts.push(meta?.owner ? `device owned by ${meta.owner}` : "device");
  }

  parts.push(`can reach ${outCount}`, `reached by ${inCount}`);
  return parts.join(", ");
}

function edgeAriaLabel(
  edge: AclEdge,
  labels: Map<string, string>,
  multiplicity: number,
  twoWay: boolean,
): string {
  const src = labels.get(edge.src) ?? edge.src;
  const dst = labels.get(edge.dst) ?? edge.dst;
  const base = twoWay ? `${src} and ${dst}, two-way flow` : `${src} to ${dst}`;
  return multiplicity > 1 ? `${base}, ${multiplicity} aggregated flows` : base;
}

/**
 * Mirror the app's theme onto React Flow, which styles its own controls and
 * background. Headplane puts an explicit `.dark`/`.light` on <html> and
 * otherwise follows the system preference — the same three states React Flow
 * accepts, so this maps across directly.
 */
function useColorMode(): "light" | "dark" | "system" {
  const [mode, setMode] = useState<"light" | "dark" | "system">("system");

  useEffect(() => {
    const read = () => {
      const classes = document.documentElement.classList;
      setMode(classes.contains("dark") ? "dark" : classes.contains("light") ? "light" : "system");
    };

    read();
    const observer = new MutationObserver(read);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
    return () => observer.disconnect();
  }, []);

  return mode;
}

function MapLegend({ userView }: { userView: boolean }) {
  const [open, setOpen] = useState(true);

  return (
    <Panel position="bottom-right">
      <div
        aria-label="Map legend"
        className={cn(
          // Bottom margin clears React Flow's attribution in the same corner.
          "mb-3 rounded-lg border-overlay bg-raised/95 text-[11px] text-fg shadow-overlay",
          open ? "px-3 py-2" : "px-2 py-1",
        )}
        role="region"
      >
        <div className="flex items-center justify-between gap-3">
          <span className="text-muted font-medium">Legend</span>
          <button
            aria-expanded={open}
            aria-label={open ? "Collapse legend" : "Expand legend"}
            className="focus-ring text-muted hover:bg-hover hover:text-fg -mr-1 inline-flex items-center rounded-sm p-0.5"
            onClick={() => setOpen((current) => !current)}
            type="button"
          >
            {open ? (
              <ChevronDown aria-hidden="true" className="size-3.5" />
            ) : (
              <ChevronUp aria-hidden="true" className="size-3.5" />
            )}
          </button>
        </div>

        {open ? (
          <div className="mt-1.5 flex flex-col gap-2">
            <div className="grid grid-cols-2 gap-x-4 gap-y-1">
              <LegendFlowItem colour={ACCENT.out} head="closed" label="Can reach" />
              <LegendFlowItem colour={ACCENT.in} head="hollow" label="Reached by" />
              <LegendFlowItem colour={ACCENT.both} head="dual" label="Both ways" />
              <LegendFlowItem colour={ACCENT.selected} head="closed" label="Selected" />
            </div>

            {userView ? (
              <div className="border-line text-muted flex items-center gap-2 border-t pt-1.5">
                <svg aria-hidden="true" className="h-3 w-7 shrink-0" viewBox="0 0 28 12">
                  <line stroke={ACCENT.idle} strokeWidth="1.25" x1="1" x2="11" y1="6" y2="6" />
                  <line stroke={ACCENT.idle} strokeWidth="3" x1="15" x2="27" y1="6" y2="6" />
                </svg>
                <span className="inline-flex items-center gap-1 whitespace-nowrap">
                  <span className="border-line-strong bg-surface text-fg rounded-sm border px-1 py-px font-mono text-[10px] leading-none">
                    3
                  </span>
                  Aggregated flows
                </span>
              </div>
            ) : null}

            <div className="border-line text-muted flex flex-wrap items-center gap-x-3 gap-y-1 border-t pt-1.5">
              <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
                <span className="border-line-strong bg-surface inline-block h-2.5 w-3.5 rounded-[3px] border" />
                Device
              </span>
              <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
                <span className="border-line-strong border-l-muted bg-surface inline-block h-2.5 w-3.5 rounded-[2px] border border-l-2" />
                Tagged
              </span>
              {userView ? (
                <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
                  <span className="border-line-strong bg-surface inline-flex h-2.5 w-4 items-center justify-end rounded-[3px] border-[1.5px] pr-0.5">
                    <span className="bg-muted size-1 rounded-[1px]" />
                  </span>
                  User
                </span>
              ) : null}
              <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
                <span className="border-line-strong bg-subtle inline-block h-2.5 w-3.5 rounded-full border border-dashed" />
                Internet / subnet
              </span>
            </div>
          </div>
        ) : null}
      </div>
    </Panel>
  );
}

function LegendFlowItem({
  colour,
  head,
  label,
}: {
  colour: string;
  head: "closed" | "hollow" | "dual";
  label: string;
}) {
  return (
    <span className="text-fg inline-flex items-center gap-1.5 whitespace-nowrap">
      <svg aria-hidden="true" className="h-3 w-7 shrink-0" viewBox="0 0 28 12">
        <line
          stroke={colour}
          strokeWidth="1.75"
          x1={head === "dual" ? 6 : 1}
          x2="21"
          y1="6"
          y2="6"
        />
        {head === "dual" ? <path d="M 7 2.5 L 1.5 6 L 7 9.5 Z" fill={colour} /> : null}
        {head === "hollow" ? (
          <path
            d="M 20.5 2.5 L 26.5 6 L 20.5 9.5 Z"
            fill="var(--hp-raised)"
            stroke={colour}
            strokeLinejoin="round"
            strokeWidth="1.4"
          />
        ) : (
          <path d="M 20.5 2.5 L 26.5 6 L 20.5 9.5 Z" fill={colour} />
        )}
      </svg>
      <span>{label}</span>
    </span>
  );
}

function Empty({ children }: { children: React.ReactNode }) {
  return (
    <div className="border-line rounded-md border" style={{ height: MAP_HEIGHT }}>
      <div className="flex h-full items-center justify-center">
        <p className="text-muted max-w-prose text-center text-sm">{children}</p>
      </div>
    </div>
  );
}

function edgeId(edge: AclEdge): string {
  return `${edge.src}->${edge.dst}`;
}

/** Direction-independent key for a node pair, so both legs share an identity. */
function pairKey(a: string, b: string): string {
  return [a, b].sort().join(" ");
}
