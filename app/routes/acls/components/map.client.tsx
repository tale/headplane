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
  /** The saved policy: the map shows what Headscale enforces. */
  policy: string;
  /** The editor buffer differs from `policy`. */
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

/** Fallback before the first measurement and for the empty states; see `useAvailableHeight`. */
const MAP_HEIGHT = "calc(var(--height-editor) - 5.5rem)";

const MIN_MAP_HEIGHT = 320;

/** Asymmetric: extra room at the bottom and left clears the legend and zoom controls. */
const FIT_PADDING = (() => {
  return {
    // Collapsed filter button only; reflowing the graph whenever the picker opens is worse.
    top: "64px",
    right: "24px",
    bottom: "96px",
    left: "56px",
  } as const;
})();

// Wider lane separation so fixed 9px arrowheads keep clean daylight between opposite legs.
const LANE_SPREAD = 6;
// Narrower than React Flow's 20px default so the two legs of a pair keep separate click targets.
const LANE_INTERACTION = 12;

/**
 * Positions address node centres, so boxes of different widths on the same point
 * stay aligned and lines between them stay straight.
 */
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
 * Measured, not summed from the parts: missing one contributor mis-sizes the canvas silently.
 * Shrinking the map shrinks the page one-for-one, so correcting by the overflow converges.
 */
function useAvailableHeight(ref: RefObject<HTMLElement | null>, watch: unknown[]): number | null {
  const [height, setHeight] = useState<number | null>(null);

  // Before paint, so React Flow starts at the final size; it keeps its viewport across resizes.
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;

    const measure = () => {
      const current = element.getBoundingClientRect().height;
      if (current === 0) return; // not laid out yet; a later pass will catch it

      // Not `scrollHeight`: it never reports less than the viewport, so slack would
      // go unseen and the map could only shrink.
      const container = element.closest("main") ?? document.body;
      const documentTop = document.documentElement.getBoundingClientRect().top;
      const marginBottom = Number.parseFloat(getComputedStyle(container).marginBottom) || 0;
      const contentBottom = container.getBoundingClientRect().bottom - documentTop + marginBottom;

      const overflow = contentBottom - window.innerHeight;
      if (Math.abs(overflow) <= 1) return; // already exact, ignore rounding

      const next = Math.max(MIN_MAP_HEIGHT, Math.round(current - overflow));
      setHeight((previous) => (previous === next ? previous : next));
    };

    // A few bounded passes: scrollbars, fonts and scroll clamping settle after paint.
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

/** URL params for the map's selection; keep in sync with `shouldRevalidate` in overview.tsx. */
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

type FilterKey = "only" | "hide" | "suspend" | "animate";

// Left/right handles for the left-to-right layout; React Flow's default top/bottom
// handles send every edge out of the bottom and back across the graph.
const HANDLE = { target: "t", source: "s" } as const;

type JumpHandler = (section: RuleSection, ruleIndex: number, token?: string) => void;

/** One grant can permit several protocols, so the protocol is part of a rule's identity here. */
function ruleKey(rule: { section: RuleSection; ruleIndex: number; proto?: string }): string {
  return `${rule.section}[${rule.ruleIndex}]:${rule.proto ?? "*"}`;
}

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
  // Anything the evaluator chokes on degrades to an empty map with the reason,
  // instead of taking down the page and its unsaved edits.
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

  // Not in the URL: hovering is transient and must not create history entries.
  const [hovered, setHovered] = useState<string | null>(null);
  const [hoveredEdge, setHoveredEdge] = useState<string | null>(null);
  // Lifted out of FilterPanel so that clicking the canvas can close it.
  const [filterOpen, setFilterOpen] = useState(false);
  const flowRef = useRef<ReactFlowInstance<Node, Edge> | null>(null);
  const layoutRef = useRef<HTMLDivElement | null>(null);
  const colorMode = useColorMode();
  const reducedMotion = usePrefersReducedMotion();
  // Re-measured when the unsaved banner or the warnings block changes height.
  const mapHeight = useAvailableHeight(layoutRef, [unsaved, evaluation.warnings.length]);

  // In the URL for free back/forward; `shouldRevalidate` in overview.tsx skips the refetch.
  const knownIds = useMemo(() => {
    const ids = new Set<string>(nodes.map((n) => n.id));
    ids.add(INTERNET);
    for (const subnet of evaluation.subnets) ids.add(subnet.id);
    return ids;
  }, [nodes, evaluation]);

  // A stale id (a since-deleted machine, say) falls back to the overview.
  const nodeParam = searchParams.get(PARAM.node);
  const selectedNode = nodeParam !== null && knownIds.has(nodeParam) ? nodeParam : null;
  // Sticky across history: entries made before a filter was picked carry no `flow`
  // and would reset it to "all" on Back. The URL still wins when it has a value.
  const [lastFlow, setLastFlow] = useState<Direction>("all");
  const flowParam = searchParams.get(PARAM.flow);
  const direction: Direction = flowParam === "in" || flowParam === "out" ? flowParam : lastFlow;

  const focusOn = (node: string | null, flow: Direction, alsoClearFilter = false) => {
    // A focus change pushes, so Back walks the nodes inspected; a direction change
    // is a change of view and replaces.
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
        // The selected flow may not be drawn in the new view.
        next.delete(PARAM.edge);
        return next;
      },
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

  // Pushes, unlike the map's own state changes, so Back lands on the map as it was;
  // the map params ride along to restore it.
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
  // An explicit set, not a live text match, so a node stays chosen after the search
  // term is cleared. Empty means no filter.
  const onlyParam = searchParams.get(PARAM.only) ?? "";
  const suspended = searchParams.get(PARAM.suspend) === "1";
  const hideOthers = searchParams.get(PARAM.hide) === "1";
  // Off by default: motion draws the eye, so only what is pointed at or picked moves.
  const animateAll = searchParams.get(PARAM.animate) === "1";

  const chosen = useMemo(
    () => new Set(onlyParam.split(",").filter((id) => id.length > 0)),
    [onlyParam],
  );

  const filterActive = !suspended && chosen.size > 0;

  /**
   * In-scope ids, or null when unfiltered. One chosen: it and its peers. Two or more:
   * exactly the chosen, since the question is what passes between them.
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

  // The inspected node is always exempt: greying the subject of the view is disorienting.
  const isMatch = (id: string) =>
    litSet === null || litSet.has(id) || (selectedNode !== null && id === selectedNode);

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
    // A selected flow narrows every view to its ends, so changing what is shown drops it.
    // Animate is exempt: it draws the same map.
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

  // One navigation: back-to-back setSearchParams calls build from the same `prev` and
  // the second drops the first. Memoised because it rides in node data.
  const inspect = useCallback(
    (id: string) => {
      setSearchParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          const ids = new Set(chosen);
          ids.add(id);
          next.set(PARAM.only, [...ids].join(","));
          next.set(PARAM.node, id);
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
  // In the URL because opening a rule unmounts this panel; an id that no longer
  // resolves falls back to no selection.
  const edgeParam = searchParams.get(PARAM.edge);
  const resolvedEdge = edgeParam === null ? null : (edgesById.get(edgeParam) ?? null);

  /**
   * A flow with a hidden or greyed end is not a selection: it would dim the map for a
   * line that is not drawn (reachable by selecting while suspended, then resuming).
   */
  const selectionHidden =
    resolvedEdge !== null && (!isMatch(resolvedEdge.src) || !isMatch(resolvedEdge.dst));
  const selectedEdge = selectionHidden ? null : resolvedEdge;

  const selectedFlows = useMemo(() => {
    if (selectedEdge === null) return [];
    // The focused view merges a two-way pair into one line, so a click there means both
    // legs; elsewhere a click is exactly the leg drawn.
    if (selectedNode === null || direction !== "all") return [selectedEdge];
    const reverse = edgesById.get(`${selectedEdge.dst}->${selectedEdge.src}`);
    return reverse ? [selectedEdge, reverse] : [selectedEdge];
  }, [selectedEdge, edgesById, selectedNode, direction]);

  const selectedId = selectedEdge === null ? null : edgeId(selectedEdge);

  const selectEdge = (id: string | null) => {
    // Pushes, so Back closes the flow and keeps the inspected node.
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

  // Also drop it from the URL so resuming the filter cannot resurrect it. Replace, not
  // push: the app is correcting its own state, and Back must not reopen the broken view.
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
    // Hovering a greyed line lifts its two machines out of the grey, previewing what
    // a click would bring in.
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
      // With nothing selected, the direction filter measures from the hovered node.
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

      const selectedEnds =
        selectedEdge === null ? null : new Set([selectedEdge.src, selectedEdge.dst]);

      // Both ends must take part in the direction, or a line would reappear through its
      // other end. Internet is never a source, so it has no lines in the outbound view.
      const participating = new Set(
        direction === "all"
          ? allIds
          : allIds.filter((id) =>
              direction === "out"
                ? (evaluation.reachOut.get(id)?.length ?? 0) > 0
                : (evaluation.reachIn.get(id)?.length ?? 0) > 0,
            ),
      );

      // Each leg is its own lane-offset edge, so a two-way pair shows two arrowheads and
      // can be clicked apart.
      const ringIds = hideOthers ? allIds.filter(isMatch) : allIds;
      const onRing = new Set(ringIds);
      const angles = ringAngles(ringIds, (id) => nodeMeta.get(id)?.groupKey ?? "__other__");
      // Sized by node count, not by the owner gaps: the gaps share this circle.
      const radius = Math.max(220, ringIds.length * 30);
      // Counted before hiding applies, so the control keeps its number while active.
      // Zero below two chosen, where hiding would strand a lone box.
      const hideableCount = chosen.size < 2 ? 0 : allIds.length - allIds.filter(isMatch).length;

      /**
       * Direction is measured from the chosen machines, else by participation (which keeps
       * Internet out of outbound). One end must be chosen: a line between two peers is noise.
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

      // Drawn lines decide membership, not participation, so grey means
      // "no traffic in this view".
      const connected = new Set<string>();
      for (const edge of drawn) {
        connected.add(edge.src);
        connected.add(edge.dst);
      }

      const inView = (id: string) =>
        isMatch(id) &&
        (connected.has(id) ||
          // A hand-picked machine is the subject of the view, even without lines.
          chosen.has(id) ||
          // Nothing filtered and no direction: an isolated machine still belongs.
          (!filterActive && direction === "all"));

      const legsPerPair = new Map<string, number>();
      for (const edge of drawn) {
        const key = pairKey(edge.src, edge.dst);
        legsPerPair.set(key, (legsPerPair.get(key) ?? 0) + 1);
      }

      // The machine line colours are measured against: one pick, or the hovered node
      // with no filter. Null past one pick, where no single direction is honest.
      const colourRef = filterActive ? (chosen.size === 1 ? [...chosen][0] : null) : hovered;
      const drawnKeys = new Set(drawn.map((edge) => `${edge.src}->${edge.dst}`));

      // Far ends from drawn lines only, or hover would claim links the map does not show.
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
        // Membership alone moves ring nodes; the direction filter only restyles lines.
        layoutId: `ring:${ringIds.join(",")}`,
        drawnIds: new Set(drawn.map(edgeId)),
        hideableCount,
        rfEdges: drawn.map((edge): Edge => {
          // Dimmed rather than hidden, until the filter is cleared or suspended.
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

          // A picked machine's traffic stays lit, not only under the cursor.
          const lit = underHoveredNode || (filterActive && !muted);

          // Only lines touching the reference machine have a direction relative to it. `lit`
          // too, or under a direction filter an unemphasised line would read as a faint stray.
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

    // Filtered: each lane owns its two-way peers. Combined: they sit on the right, so an
    // all-to-all policy does not pile every node into one column.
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

    // Counted from the unfiltered lanes: what hiding WOULD remove. Zero below two
    // chosen, where every lane is lit by definition.
    const hideableCount =
      chosen.size < 2 ? 0 : [...rawRight, ...rawLeft].filter((id) => !isMatch(id)).length;

    // Under a filter the view is one-way, so a peer takes that direction's
    // colour even if it also talks back — matching the single arrow drawn.
    const roleOf = (id: string): Role => {
      if (direction === "out") return "out";
      if (direction === "in") return "in";
      return reachOut.has(id) && reachIn.has(id) ? "both" : reachOut.has(id) ? "out" : "in";
    };

    // A picked flow narrows the view to its two ends, like hovering on the overview.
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

    // Fold each pair into one two-headed line: with fixed source-right/target-left anchors
    // a separate return leg would wrap all the way around. The overview uses real lanes.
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
      // Here the direction filter does move nodes (it empties a lane), so lanes are in the key.
      layoutId: `focus:${selectedNode}|${leftLane.join(",")}|${rightLane.join(",")}`,
      // Every leg this view accounts for: a two-way pair's return leg is selectable via its line.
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
   * Toggles filter membership, never what merely looks lit: at one chosen machine its
   * peers are lit too, and a click on one meaning "remove" would invert the gesture.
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
    // Greyed flow: a click adds its two machines to the filter rather than open its rules.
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

  // A selection can also survive into a view that does not draw it, with both ends
  // passing `isMatch`. Post-render, because only the graph memo knows what it drew.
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

  // React Flow writes measured sizes back via onNodesChange and floating edges need them;
  // a new object per hover drops them, so reuse each node object across renders.
  const previousLayout = useRef(layoutId);

  useEffect(() => {
    // Re-position only on a new layout, so a hover or a hand-dragged node keeps its place.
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

  // Re-frame on a new arrangement only, keeping the user's pan and zoom. `mapHeight` too:
  // React Flow keeps its viewport across resizes, so a late measurement would misframe it.
  useEffect(() => {
    const frame = requestAnimationFrame(() => flowRef.current?.fitView({ padding: FIT_PADDING }));
    return () => cancelAnimationFrame(frame);
  }, [layoutId, mapHeight]);

  /** Back out one level at a time; shared by Escape and pane clicks so the two cannot drift. */
  const stepBack = () => {
    setHovered(null);
    setHoveredEdge(null);
    // Clicking away from an open picker only closes it; the selection goes on a second click.
    if (filterOpen) {
      setFilterOpen(false);
      return;
    }
    if (selectedEdge !== null) {
      selectEdge(null);
      return;
    }
    if (selectedNode !== null) {
      // Inspecting set both focus and filter, so undo both, but only if that machine is
      // all the filter holds: earlier picks are the user's own.
      const inspectPutItThere = chosen.size === 1 && chosen.has(selectedNode);
      focusOn(null, direction, inspectPutItThere);
      return;
    }
    // Last level: the filter itself, so the background click always does something.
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
      {/* The map shows the saved policy, not the draft; say so. */}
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
            : hiddenCount === 0
              ? "Click the background to show all"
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
            {/* Its empty area would swallow canvas clicks; the children opt back in. */}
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
            // Suspending must reach the panel too, or it keeps describing only the chosen
            // machines while the canvas un-greys the rest.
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
                {/* Only rule-scoped warnings can be located; a parse failure has no rule. */}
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
      : // No floor: a fixed minimum crowds neighbours on a small ring.
        "max-w-[216px]";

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

      {/* Faded rather than hidden so it stays in tab order, and outside the dimmed box
          so pointer users can inspect any node. */}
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

function nodeCentre(node: InternalNode<Node>) {
  return {
    x: node.internals.positionAbsolute.x + (node.measured?.width ?? 0) / 2,
    y: node.internals.positionAbsolute.y + (node.measured?.height ?? 0) / 2,
  };
}

/**
 * Applies the lane offset before finding the border: shifting a point already on it
 * slides it along and often inside, burying the arrowhead.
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

function perpendicular(
  from: { x: number; y: number },
  to: { x: number; y: number },
): { x: number; y: number } {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const length = Math.hypot(dx, dy) || 1;
  return { x: -dy / length, y: dx / length };
}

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
 * Follows the filter, changing mode at two like the greying. One machine: everything
 * it talks to, since one machine has no "between". Two or more: what passes between.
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

  // One chosen machine is the subject; `selected` covers a hand-made URL that focuses
  // a node without filtering it.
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
  // The direction filter applies here too, so the panel matches what the canvas draws.
  const allOutbound = direction === "in" ? [] : groupByRule(evaluation.edges, selected, "out");
  const allInbound = direction === "out" ? [] : groupByRule(evaluation.edges, selected, "in");

  const surviving = (groups: RuleGrouping[]) =>
    groups.filter((group) => group.peers.some(isVisible));
  const outbound = surviving(allOutbound);
  const inbound = surviving(allInbound);
  // Peers filtered out, not missing: calling the node isolated would be wrong.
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
 * Grouped by flow, not rule, so a pair is not repeated per rule and per dst alias.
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

  // Sort both legs of a conversation together so a two-way pair reads as one.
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
        // Said out loud: with the map still full of lines, a blank column would look broken.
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
              // Direction needs a reference point, so rails stay neutral in the overview.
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
  // Match the canvas: filtered-out peers drop out, and so does a rule left with none.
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
      {/* Tinted rails, not boxed cards, so borders do not compete with text. The rule's own
          src → dst is left out: the magnifier opens the source. */}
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

  // Direction is relative to the inspected node; the overview has none, so both legs
  // stay neutral there.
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

      {/* One section per direction, each naming its own ends: the header cannot say both. */}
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
                    {/* Protocol only: the ports are listed in full below. */}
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
                  {/* Only the dst tokens that matched this flow, not the rule's whole dst list. */}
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

/** One card per rule: dsts resolving to the same machine would otherwise repeat it. */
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

/** Capped by token count, not lines: how many fit on a line depends on the panel width. */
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

/** Icon only: a label would repeat identically on every card. */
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
  // A plain icon, not a disabled <button>: the tooltip trigger is already a button, and
  // a disabled control often swallows the hover that would explain it.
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
 * Uses `title`, not `~/components/tooltip` (whose trigger is a button). Disabled, it is
 * a span, since a disabled button swallows the hover that would explain it.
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

const PANEL_EDGE_GAP = 24;

/** Right and down only: the panel is anchored top-left, so growing the other way would move it. */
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
    // Before the first drag the panel is at its natural size: the floor.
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
      // Only if still held: releasing a pointer the browser already released throws, which
      // would skip removing the listeners and leave the panel resizing.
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

  // Chosen or not, a hit is a hit. No term means nothing to bulk-act on: "select all"
  // over the whole roster equals no filter.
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
        "border-overlay bg-raised shadow-overlay",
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
        {/* Clears the term first, closing only once empty: inside the field it reads as the
            field's own clear button. */}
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

      {/* `min-h-0` or the flex child refuses to shrink below its content and overflows.
          20rem fits eight rows plus a group heading. */}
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
        {/* Says so plainly: while suspended, none of the controls below do anything. */}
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

      {/* A button so it is focusable and announced; the pointer handler does the work. */}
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

/** Labelled by direction so it is not mistaken for the rule's aliases; capped for wildcards. */
function PeerList({ label, names }: { label: string; names: string[] }) {
  const [expanded, setExpanded] = useState(false);
  const limit = 3;
  const hidden = names.length - limit;
  const shown = expanded || hidden <= 0 ? names : names.slice(0, limit);

  return (
    <p className="mt-1 break-words">
      {/* Machines full-strength, ports muted monospace, to tell them apart at a glance. */}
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
function ringAngles(ids: string[], groupKeyOf: (id: string) => string): number[] {
  if (ids.length === 0) return [];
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
  // -90° so the first node sits at the top of the circle.
  return offsets.map((offset) => (offset / cursor) * 2 * Math.PI - Math.PI / 2);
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

/** Headplane's `.dark`/`.light`/system states map directly onto React Flow's colour modes. */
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
        {open ? (
          // Two rows only: the fit padding below the graph reserves no more.
          <div className="flex flex-col gap-1.5">
            <div className="flex items-center gap-x-3">
              <LegendFlowItem colour={ACCENT.out} head="closed" label="Can reach" />
              <LegendFlowItem colour={ACCENT.in} head="hollow" label="Reached by" />
              <LegendFlowItem colour={ACCENT.both} head="dual" label="Both ways" />
              <LegendFlowItem colour={ACCENT.selected} head="closed" label="Selected" />
            </div>

            <div className="text-muted flex items-center gap-x-3">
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
              {userView ? (
                <span className="inline-flex items-center gap-1 whitespace-nowrap">
                  <span className="border-line-strong bg-surface text-fg rounded-sm border px-1 py-px font-mono text-[10px] leading-none">
                    3
                  </span>
                  flows
                </span>
              ) : null}
              <button
                aria-expanded
                aria-label="Collapse legend"
                className="focus-ring hover:bg-hover hover:text-fg -mr-1 ml-auto inline-flex items-center rounded-sm p-0.5"
                onClick={() => setOpen(false)}
                type="button"
              >
                <ChevronDown aria-hidden="true" className="size-3.5" />
              </button>
            </div>
          </div>
        ) : (
          <button
            aria-expanded={false}
            className="focus-ring text-muted hover:text-fg inline-flex items-center gap-1 rounded-sm"
            onClick={() => setOpen(true)}
            type="button"
          >
            Legend
            <ChevronUp aria-hidden="true" className="size-3.5" />
          </button>
        )}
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
