import {
  CircleX,
  Construction,
  Eye,
  FileX,
  FlaskConical,
  Pencil,
  Share2,
  Shield,
  TagsIcon,
} from "lucide-react";
import type { ReactNode } from "react";
import { Suspense, lazy, useEffect, useMemo, useRef, useState } from "react";
// Aliased: this module also exports a route-level ErrorBoundary, which is the
// thing we are specifically trying not to reach.
import { ErrorBoundary as RenderErrorBoundary } from "react-error-boundary";
import {
  isRouteErrorResponse,
  type ShouldRevalidateFunction,
  useFetcher,
  useSearchParams,
} from "react-router";

import Button from "~/components/button";
import Callout from "~/components/callout";
import Code from "~/components/code";
import Link from "~/components/link";
import PageError, { ErrorState } from "~/components/page-error";
import PageHeader from "~/components/page-header";
import { Tabs, TabsList, TabsPanel, TabsTab } from "~/components/tabs";
import { isApiError } from "~/server/headscale/api/error-client";
import {
  parsePolicy,
  policyDestinations,
  policySources,
  serializePolicy,
  type Policy,
} from "~/utils/acl-policy";
import { locateRules, locateRuleToken } from "~/utils/acl/locate";
import type { ActionResult } from "~/utils/form";
import { toastClientAction } from "~/utils/toast";

import type { Route } from "./+types/overview";
import { aclAction } from "./acl-action";
import { aclLoader } from "./acl-loader";
import Fallback from "./components/fallback";
import RulesEditor from "./components/rules-editor";
import TagsGroupsEditor from "./components/tags-groups-editor";

const LazyEditor = lazy(() =>
  import("./components/cm.client").then((m) => ({ default: m.Editor })),
);
const LazyDiffer = lazy(() =>
  import("./components/cm.client").then((m) => ({ default: m.Differ })),
);
const LazyMap = lazy(() =>
  import("./components/map.client").then((m) => ({ default: m.ReachabilityMap })),
);

export const loader = aclLoader;
export const action = aclAction;
export const clientAction = toastClientAction;

/** Must list every <TabsTab value>, or that tab cannot be selected. */
const TAB_VALUES = ["rules", "tags", "edit", "diff", "preview", "map"] as const;
type TabValue = (typeof TAB_VALUES)[number];

function isTabValue(value: string | null): value is TabValue {
  return value !== null && (TAB_VALUES as readonly string[]).includes(value);
}

/**
 * The reachability map stores its selection in the URL so browser back/forward
 * navigate between focused nodes. Those params are purely client-side, so a
 * node click must not refetch the policy and machine list — and must not
 * disturb the unsaved editor buffer. Anything else (including the explicit
 * revalidation after a save) still goes through as normal.
 */
export const shouldRevalidate: ShouldRevalidateFunction = ({
  currentUrl,
  nextUrl,
  formMethod,
  defaultShouldRevalidate,
}) => {
  if (formMethod !== undefined) return defaultShouldRevalidate;

  const uiParams = [
    "node",
    "flow",
    "edge",
    "tab",
    "rule",
    "section",
    "token",
    "only",
    "hide",
    "qoff",
    "anim",
    "view",
  ];
  const mapParamsChanged = uiParams.some(
    (param) => currentUrl.searchParams.get(param) !== nextUrl.searchParams.get(param),
  );
  if (!mapParamsChanged) return defaultShouldRevalidate;

  // Only skip when those client-side params are the *only* thing that changed.
  const withoutMapParams = (url: URL) => {
    const params = new URLSearchParams(url.searchParams);
    for (const param of uiParams) params.delete(param);
    return `${url.pathname}?${params.toString()}`;
  };

  return withoutMapParams(currentUrl) !== withoutMapParams(nextUrl);
};

export default function Page({
  loaderData: { access, writable, canEditGrants, policy, users, tagUsage, nodes, mapUsers },
}: Route.ComponentProps) {
  const [codePolicy, setCodePolicy] = useState(policy);
  const [savedPolicy, setSavedPolicy] = useState(policy);
  if (savedPolicy !== policy) {
    setSavedPolicy(policy);
    setCodePolicy(policy);
  }

  const fetcher = useFetcher<ActionResult>();
  const [searchParams, setSearchParams] = useSearchParams();
  // The tab is in the URL, so any tab can be the first one rendered, and the
  // `.client` panels have nothing to render on the server.
  const [hydrated, setHydrated] = useState(false);
  useEffect(() => setHydrated(true), []);
  const disabled = !access || !writable; // Disable if no permission or not writable

  // The tab lives in the URL so that "show this rule in the file" is a real
  // history entry: Back returns to the map tab with its selection intact.
  const tabParam = searchParams.get("tab");
  const tab: TabValue = isTabValue(tabParam) ? tabParam : "rules";

  // Ranges are scanned from the LIVE buffer, not the saved policy — unsaved
  // edits shift every offset, and highlighting the wrong rule is worse than
  // not highlighting at all.
  //
  // The buffer is deliberately read through a ref rather than being a
  // dependency: locateRules walks the whole policy, the result is consumed
  // once per jump, and depending on the text would rescan on every keystroke
  // for as long as the params stayed in the URL.
  const bufferRef = useRef(codePolicy);
  bufferRef.current = codePolicy;

  const ruleRaw = searchParams.get("rule");
  const tokenParam = searchParams.get("token");
  const sectionParam = searchParams.get("section") === "grants" ? "grants" : "acls";
  const ruleParam = Number(ruleRaw);
  const highlight = useMemo(() => {
    if (ruleRaw === null || !Number.isInteger(ruleParam)) return undefined;
    const buffer = bufferRef.current;
    try {
      const rule = locateRules(buffer, sectionParam).find((range) => range.index === ruleParam);
      if (!rule) return undefined;
      // Narrow to the offending token when one was named; fall back to the
      // whole rule if it cannot be found, e.g. after an edit moved it.
      if (tokenParam) return locateRuleToken(buffer, rule, tokenParam) ?? rule;
      return rule;
    } catch {
      // Scanning someone else's policy should never take the page down.
      return undefined;
    }
  }, [ruleRaw, ruleParam, sectionParam, tokenParam]);

  const selectTab = (next: string | number) => {
    setSearchParams(
      (prev) => {
        const params = new URLSearchParams(prev);
        // "rules" is the default, so it stays out of the URL.
        if (next === "rules") params.delete("tab");
        else params.set("tab", String(next));
        // A highlight belongs to one visit to the editor, not to the tab.
        params.delete("rule");
        params.delete("section");
        params.delete("token");
        return params;
      },
      // Replace: switching tabs by hand is not a step worth retracing.
      { preventScrollReset: true, replace: true },
    );
  };

  const parsed = useMemo(() => parsePolicy(codePolicy), [codePolicy]);
  const sources = useMemo(
    () => (parsed.ok ? policySources(parsed.policy, users) : []),
    [parsed, users],
  );
  const destinations = useMemo(
    () => (parsed.ok ? policyDestinations(parsed.policy, users) : []),
    [parsed, users],
  );

  // The structured editors round-trip through the policy text, so the file
  // editor, the diff view and Save all work off one source of truth.
  function applyPolicy(next: Policy) {
    setCodePolicy(serializePolicy(next));
  }

  function structuredPanel(render: (value: Policy) => ReactNode) {
    if (!parsed.ok) {
      return (
        <div className="p-4">
          <Callout
            className="my-4 max-w-2xl"
            title="Policy cannot be edited visually"
            variant="error"
          >
            The policy could not be parsed ({parsed.error}). Fix it in the <Code>Edit file</Code>{" "}
            tab and the visual editor will come back.
          </Callout>
        </div>
      );
    }

    return (
      <div className="flex flex-col gap-4 p-4">
        {parsed.hasComments ? (
          <Callout className="my-4 max-w-2xl" title="Comments will be removed" variant="warning">
            This policy contains comments. Saving a change made in the visual editor rewrites the
            policy and drops them.
          </Callout>
        ) : null}
        {render(parsed.policy)}
      </div>
    );
  }

  return (
    <div>
      <PageHeader
        description={
          <>
            The ACL file is used to define the access control rules for your network. You can find
            more information about the ACL file in the{" "}
            <Link external styled to="https://tailscale.com/kb/1018/acls">
              Tailscale ACL guide
            </Link>{" "}
            and the{" "}
            <Link external styled to="https://headscale.net/stable/ref/acls/">
              Headscale docs
            </Link>
            .
          </>
        }
        title="Access Control List (ACL)"
      />
      {!access ? (
        <Callout className="my-4 max-w-2xl" title="ACL Policy restricted" variant="warning">
          You do not have the necessary permissions to edit the Access Control List policy. Please
          contact your administrator to request access or to make changes to the ACL policy.
        </Callout>
      ) : !writable ? (
        <Callout className="my-4 max-w-2xl" title="Read-only ACL Policy" variant="error">
          The ACL policy mode is most likely set to <Code>file</Code> in your Headscale
          configuration. This means that the ACL file cannot be edited through the web interface. In
          order to resolve this, you'll need to set <Code>policy.mode</Code> to{" "}
          <Code>database</Code> in your Headscale configuration.
        </Callout>
      ) : undefined}
      {fetcher.data?.ok === false && (
        <Callout className="my-4 max-w-2xl" title="Couldn't save the policy" variant="error">
          {fetcher.data.errors.form ?? fetcher.data.errors.policy}
        </Callout>
      )}
      <Tabs className="mb-4" label="ACL Editor" onValueChange={selectTab} value={tab}>
        <TabsList>
          <TabsTab value="rules">
            <div className="flex items-center gap-2">
              <Shield className="p-1" />
              <span>Rules</span>
            </div>
          </TabsTab>
          <TabsTab value="tags">
            <div className="flex items-center gap-2">
              <TagsIcon className="p-1" />
              <span>Tags &amp; Groups</span>
            </div>
          </TabsTab>
          <TabsTab value="edit">
            <div className="flex items-center gap-2">
              <Pencil className="p-1" />
              <span>Edit file</span>
            </div>
          </TabsTab>
          <TabsTab value="diff">
            <div className="flex items-center gap-2">
              <Eye className="p-1" />
              <span>Preview changes</span>
            </div>
          </TabsTab>
          <TabsTab value="preview">
            <div className="flex items-center gap-2">
              <FlaskConical className="p-1" />
              <span>Preview rules</span>
            </div>
          </TabsTab>
          <TabsTab value="map">
            <div className="flex items-center gap-2">
              <Share2 className="p-1" />
              <span>Reachability map</span>
            </div>
          </TabsTab>
        </TabsList>
        <TabsPanel value="rules">
          {structuredPanel((value) => (
            <RulesEditor
              canEditGrants={canEditGrants}
              destinations={destinations}
              isDisabled={disabled}
              onChange={applyPolicy}
              policy={value}
              sources={sources}
            />
          ))}
        </TabsPanel>
        <TabsPanel value="tags">
          {structuredPanel((value) => (
            <TagsGroupsEditor
              isDisabled={disabled}
              onChange={applyPolicy}
              policy={value}
              tagUsage={tagUsage}
              users={users}
            />
          ))}
        </TabsPanel>
        <TabsPanel value="edit">
          <Suspense fallback={<Fallback />}>
            {hydrated ? (
              <LazyEditor
                highlight={highlight}
                // Identifies the jump itself: it changes when you ask for a
                // different rule or token, and not when you edit the buffer.
                highlightKey={`${sectionParam}:${ruleRaw ?? ""}:${tokenParam ?? ""}`}
                isDisabled={disabled}
                onChange={setCodePolicy}
                value={codePolicy}
              />
            ) : (
              <Fallback />
            )}
          </Suspense>
        </TabsPanel>
        <TabsPanel value="diff">
          <Suspense fallback={<Fallback />}>
            {hydrated ? <LazyDiffer left={policy} right={codePolicy} /> : <Fallback />}
          </Suspense>
        </TabsPanel>
        <TabsPanel value="preview">
          <div className="flex flex-col items-center py-8">
            <Construction />
            <p className="mt-4 w-1/2 text-center">
              Previewing rules is not available yet. This feature is still in development and is
              pretty complicated to implement. Hopefully I will be able to get to it soon.
            </p>
          </div>
        </TabsPanel>
        <TabsPanel value="map">
          {/*
            The map is a read-only view built on a lot of assumptions about
            policy shape, and it has only been exercised against a handful of
            real ones. If it fails it must fail alone: the editor on the other
            tab may be holding unsaved changes, and the route-level
            ErrorBoundary would replace the entire page.
          */}
          <RenderErrorBoundary
            fallback={
              <div className="flex flex-col items-center gap-2.5 py-8">
                <CircleX />
                <p className="text-lg font-semibold">Failed to render the reachability map.</p>
                <p className="text-muted max-w-prose text-center text-sm">
                  Your policy is untouched and still editable on the other tabs. If this keeps
                  happening, the policy shape is worth reporting.
                </p>
              </div>
            }
          >
            <Suspense fallback={<Fallback />}>
              {/*
                Fed the SAVED policy, not the editor buffer: this map describes
                what Headscale is actually enforcing right now. `unsaved` lets
                it say so when the buffer has diverged, rather than quietly
                showing something other than your draft.
              */}
              {hydrated ? (
                <LazyMap
                  nodes={nodes}
                  policy={policy}
                  unsaved={codePolicy !== policy}
                  users={mapUsers}
                />
              ) : (
                <Fallback />
              )}
            </Suspense>
          </RenderErrorBoundary>
        </TabsPanel>
      </Tabs>
      {/*
        Editing controls, so they only belong to the editing tabs. The map is a
        read-only view of the same buffer — showing Save under it implies the
        map is something you are composing.
      */}
      {tab === "map" ? undefined : (
        <>
          <Button
            className="mr-2"
            disabled={
              disabled ||
              fetcher.state !== "idle" ||
              codePolicy.trim().length === 0 ||
              !parsed.ok ||
              codePolicy === policy
            }
            onClick={() => {
              fetcher.submit({ intent: "save", policy: codePolicy }, { method: "POST" });
            }}
            variant="primary"
          >
            Save
          </Button>
          <Button
            disabled={disabled || fetcher.state !== "idle" || codePolicy === policy}
            onClick={() => {
              // Reset the editor to the original policy
              setCodePolicy(policy);
            }}
          >
            Discard changes
          </Button>
        </>
      )}
    </div>
  );
}

export function ErrorBoundary({ error }: Route.ErrorBoundaryProps) {
  if (
    isRouteErrorResponse(error) &&
    isApiError(error.data) &&
    error.data.rawData.includes("reading policy from path") &&
    error.data.rawData.includes("no such file or directory")
  ) {
    return (
      <ErrorState
        description={
          <>
            Headscale is set to read its policy from a file, and that file doesn't exist. Create it
            at the path in Headscale's config, or set <Code>policy.mode</Code> to{" "}
            <Code>database</Code> so Headplane can manage the policy here.
          </>
        }
        icon={<FileX />}
        title="The policy file is missing"
      />
    );
  }

  return <PageError error={error} page="the access control policy" />;
}
