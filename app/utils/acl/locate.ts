import { findNodeAtLocation, parseTree } from "jsonc-parser";

import type { RuleSection } from "./model";

export interface RuleRange {
  /** Matches AclRule.index — position in the source array, skipped rules included. */
  index: number;
  start: number;
  end: number;
}

export function locateRules(policyText: string, section: RuleSection = "acls"): RuleRange[] {
  const tree = parseTree(policyText, [], { allowTrailingComma: true });
  const list = tree ? findNodeAtLocation(tree, [section]) : undefined;
  if (list?.type !== "array") return [];

  return (list.children ?? []).map((child, index) => ({
    index,
    start: child.offset,
    end: child.offset + child.length,
  }));
}

/**
 * Quoted match first so `bob` cannot hit `bobcat`; bare fallback because a dst
 * alias like `tag:web` only appears as `"tag:web:80"`.
 */
export function locateRuleToken(
  policyText: string,
  rule: RuleRange,
  token: string,
): RuleRange | null {
  if (token.length === 0) return null;
  const haystack = policyText.slice(rule.start, rule.end);

  const quoted = haystack.indexOf(`"${token}"`);
  if (quoted !== -1) {
    const start = rule.start + quoted + 1; // skip the opening quote
    return { index: rule.index, start, end: start + token.length };
  }

  const bare = haystack.indexOf(token);
  if (bare === -1) return null;
  return { index: rule.index, start: rule.start + bare, end: rule.start + bare + token.length };
}
