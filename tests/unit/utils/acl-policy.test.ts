import { describe, expect, test } from "vitest";

import {
  asUserReference,
  formatPolicy,
  groupsForUser,
  hasPortSpec,
  isValidGroupName,
  isValidHostName,
  isValidRoute,
  isValidTagName,
  parsePolicy,
  patchPolicy,
  policyDestinations,
  policySources,
  serializePolicy,
  setUserGroups,
  withDefaultPort,
} from "~/utils/acl-policy";

const POLICY = `{
  // Teams that can be referenced from rules
  "groups": {
    "group:eng": ["alice@", "bob@"],
    "group:ops": ["ops@"]
  },
  "tagOwners": {
    "tag:server": ["group:ops"]
  },
  "hosts": {
    "office": "100.64.0.0/24"
  },
  "acls": [
    { "action": "accept", "src": ["group:eng"], "dst": ["tag:server:22"] }
  ],
  "ssh": [
    { "action": "check", "src": ["group:ops"], "dst": ["tag:server"], "users": ["root"], "checkPeriod": "12h" }
  ],
  "grants": [
    { "src": ["group:eng"], "dst": ["tag:server"], "ip": ["tcp:443"] }
  ],
  "autoApprovers": {
    "routes": { "10.0.0.0/8": ["group:ops"] },
    "exitNode": ["tag:exit"]
  },
  "nodeAttrs": [{ "target": ["*"], "attr": ["funnel"] }]
}`;

function parseOrThrow(raw: string) {
  const result = parsePolicy(raw);
  if (!result.ok) {
    throw new Error(result.error);
  }
  return result;
}

describe("patchPolicy", () => {
  test("changing membership leaves unrelated sections and file comments verbatim", () => {
    const raw = `// start
{
  "groups": { "group:eng": ["amy@"] },
  // other settings
  "nodeAttrs": [ /* inside */ ],
  "tests" : [ /* untouched */ ],
  "acls": [ /* empty */ ],
} // end`;
    const next = setUserGroups(parseOrThrow(raw).policy, "bob", ["group:eng"]);
    expect(patchPolicy(raw, next)).toBe(raw.replace('["amy@"]', '["amy@", "bob@"]'));
  });

  test("creating groups from the user editor preserves the existing policy", () => {
    const raw = `{\r\n    "tests": ["https://example.com", "/* literal */"], // keep\r\n}`;
    const next = setUserGroups(parseOrThrow(raw).policy, "bob", ["group:eng"]);
    const output = patchPolicy(raw, next);
    expect(output).toContain(raw.slice(0, -1));
    expect(output).toContain('\r\n    "groups"');
    expect(output).not.toMatch(/(?<!\r)\n/);
    expect(parseOrThrow(output).policy.groups).toEqual(next.groups);
  });

  test("a new section in an empty object uses the normal policy layout", () => {
    const raw = "// start\n{}\n";
    const next = setUserGroups(parseOrThrow(raw).policy, "bob", ["group:eng"]);
    expect(patchPolicy(raw, next)).toBe(`// start\n${serializePolicy(next)}`);
  });

  test("map edits leave sibling entries and their comments intact", () => {
    const raw = `{
      "groups": { "group:eng": ["amy@"], /* ops */ "group:ops": [ "ops@" ] },
      "tagOwners": { "tag:web": ["amy@"] /* web */ },
      "hosts": { "old": "100.64.0.1",
        // office network
        "office": "100.64.0.0/24" },
      "autoApprovers": {
        "exitNode": [ /* gateway */ "ops@" ],
        "routes": { "10.0.0.0/8": ["amy@"], /* lab */ "192.168.0.0/16": ["ops@"] }
      }
    }`;
    const next = setUserGroups(parseOrThrow(raw).policy, "bob", ["group:eng"]);
    next.tagOwners = { "tag:db": ["ops@"], ...next.tagOwners };
    delete next.hosts.old;
    next.autoApprovers.routes["10.0.0.0/8"] = ["bob@"];
    const output = patchPolicy(raw, next);
    expect(parseOrThrow(output).policy).toEqual(next);
    expect(output).toContain('/* ops */ "group:ops": [ "ops@" ]');
    expect(output).toContain('"tag:web": ["amy@"] /* web */');
    expect(output).toContain('// office network\n        "office": "100.64.0.0/24"');
    expect(output).toContain('/* lab */ "192.168.0.0/16": ["ops@"]');
    expect(output).toContain('"exitNode": [ /* gateway */ "ops@" ],');
  });

  test.each(["acls", "ssh", "grants", "exitNode"] as const)(
    "%s comments follow surviving entries through deletion, reordering, editing and appending",
    (section) => {
      const entry = (user: string) =>
        section === "exitNode" ? `"${user}@"` : `{ "src" : ["${user}@"] }`;
      const routes = `"routes": { /* lab */ "10.0.0.0/8": ["ops@"] }`;
      const policy = (items: string) =>
        section === "exitNode"
          ? `{"autoApprovers": { ${routes}, "exitNode": [${items}] }}`
          : `{"${section}": [${items}]}`;
      const kept = `// engineering\n    ${entry("bob")}, // primary`;
      const raw = policy(`
    ${entry("amy")},
    ${kept}
    ${entry("cam")},
    /* admin */ ${entry("dan")} // backup
  `);
      let output = raw;
      for (const users of [
        ["bob", "cam", "dan"],
        ["dan", "bob", "cam"],
        ["dan", "bob", "eve"],
        ["dan", "bob", "eve", "fox"],
      ]) {
        const next = parseOrThrow(policy(users.map(entry).join(","))).policy;
        output = patchPolicy(output, next);
        expect(parseOrThrow(output).policy).toEqual(next);
        expect(output).toContain(kept);
        expect(output).toContain(`/* admin */ ${entry("dan")}`);
        expect(output).toContain("// backup");
        if (section === "exitNode") expect(output).toContain(routes);
      }
    },
  );

  test("identical rules can be edited and removed independently", () => {
    const rule = `{ "src": ["amy@"], "dst": ["*:22"] }`;
    const raw = `{ "acls": [/* first */ ${rule}, ${rule}, ${rule}] }`;
    const { policy: next } = parseOrThrow(raw);
    next.acls[1].dst = ["*:443"];
    next.acls.pop();
    const output = patchPolicy(raw, next);
    expect(output).toContain(`/* first */ ${rule}`);
    expect(parseOrThrow(output).policy.acls).toEqual(next.acls);
  });

  test("editing the first duplicate keeps the second rule's own comments", () => {
    const raw = `{"acls": [{"src":["amy@"]}, /* second */ {"src":["amy@"]}]}`;
    const { policy } = parseOrThrow(raw);
    policy.acls[0].src = ["bob@"];
    const output = patchPolicy(raw, policy);
    expect(output).toContain('/* second */ {"src":["amy@"]}');
    expect(parseOrThrow(output).policy).toEqual(policy);
  });

  test("deleting either duplicate rule preserves the surviving rule's comments", () => {
    const rule = `{ "src": ["amy@"], "dst": ["*:22"] }`;
    for (const raw of [
      `{"acls": [/* first */ ${rule}, /* second */ ${rule}]}`,
      `{"acls":[/* first */ ${rule},\n  /* second */ ${rule}]}`,
    ]) {
      const { policy: prev } = parseOrThrow(raw);

      const dropFirst = { ...prev, acls: prev.acls.filter((_, i) => i !== 0) };
      const afterFirst = patchPolicy(raw, dropFirst, prev);
      expect(afterFirst).toContain(`/* second */ ${rule}`);
      expect(afterFirst).not.toContain("/* first */");
      expect(parseOrThrow(afterFirst).policy.acls).toEqual(dropFirst.acls);

      const dropSecond = { ...prev, acls: prev.acls.filter((_, i) => i !== 1) };
      const afterSecond = patchPolicy(raw, dropSecond, prev);
      expect(afterSecond).toContain(`/* first */ ${rule}`);
      expect(afterSecond).not.toContain("/* second */");
      expect(parseOrThrow(afterSecond).policy.acls).toEqual(dropSecond.acls);

      const swapped = { ...prev, acls: [prev.acls[1], prev.acls[0]] };
      const afterSwap = patchPolicy(raw, swapped, prev);
      expect(afterSwap.indexOf("/* second */")).toBeLessThan(afterSwap.indexOf("/* first */"));
    }
  });

  test("multiline leading block comments stay attached to the following entry", () => {
    const groupsRaw = `{
  "groups": {
    "group:a": [], /* B
                      team */ "group:b": []
  }
}`;
    const groupsNext = parseOrThrow(groupsRaw).policy;
    delete groupsNext.groups["group:a"];
    const groupsOut = patchPolicy(groupsRaw, groupsNext);
    expect(groupsOut).toContain('/* B\n                      team */ "group:b": []');
    expect(parseOrThrow(groupsOut).policy).toEqual(groupsNext);

    const aclsRaw = `{
  "acls": [
    { "src": ["amy@"] }, /* B
                            rule */ { "src": ["bob@"] }
  ]
}`;
    const aclsPrev = parseOrThrow(aclsRaw).policy;
    const aclsNext = { ...aclsPrev, acls: aclsPrev.acls.filter((_, i) => i !== 0) };
    const aclsOut = patchPolicy(aclsRaw, aclsNext, aclsPrev);
    expect(aclsOut).toContain('/* B\n                            rule */ { "src": ["bob@"] }');
    expect(parseOrThrow(aclsOut).policy).toEqual(aclsNext);
  });

  test("comments inside empty containers survive full add/add/delete/delete lifecycles", () => {
    for (const [groupsRaw, expectedComment] of [
      [`{\n  "groups": { // header\n  }\n}`, "// header"],
      [`{\n  "groups": {\n    // Engineering groups\n  }\n}`, "// Engineering groups"],
    ] as const) {
      let text: string = groupsRaw;
      let prev = parseOrThrow(text).policy;
      const p1 = setUserGroups(prev, "amy", ["group:a"]);
      text = patchPolicy(text, p1, prev);
      expect(text).toContain(expectedComment);

      prev = parseOrThrow(text).policy;
      const p2 = setUserGroups(prev, "bob", ["group:b"]);
      text = patchPolicy(text, p2, prev);
      expect(text).toContain(expectedComment);

      prev = parseOrThrow(text).policy;
      const p3 = { ...prev, groups: { "group:b": prev.groups["group:b"] } };
      text = patchPolicy(text, p3, prev);
      expect(text).toContain(expectedComment);
      expect(parseOrThrow(text).policy.groups).toEqual({ "group:b": ["bob@"] });

      prev = parseOrThrow(text).policy;
      text = patchPolicy(text, { ...prev, groups: {} }, prev);
      expect(text).toContain('"groups"');
      expect(text).toContain(expectedComment);
    }

    const ruleA = { action: "accept", src: ["amy@"], dst: ["*:22"], extra: {} };
    const ruleB = { action: "accept", src: ["bob@"], dst: ["*:443"], extra: {} };
    for (const [aclsRaw, comments] of [
      [`{\n  "acls": [ /* none */ ]\n}`, ["/* none */"]],
      [
        `{\n  "acls": [\n    /* Reserved for future rules */\n  ]\n}`,
        ["/* Reserved for future rules */"],
      ],
      [`{"acls":[ // first\n  // second\n]}`, ["// first", "// second"]],
    ] as const) {
      let text: string = aclsRaw;
      let prev = parseOrThrow(text).policy;
      text = patchPolicy(text, { ...prev, acls: [ruleA] }, prev);
      for (const c of comments) expect(text).toContain(c);

      prev = parseOrThrow(text).policy;
      text = patchPolicy(text, { ...prev, acls: [...prev.acls, ruleB] }, prev);
      for (const c of comments) expect(text).toContain(c);

      prev = parseOrThrow(text).policy;
      text = patchPolicy(text, { ...prev, acls: prev.acls.filter((_, i) => i !== 0) }, prev);
      for (const c of comments) expect(text).toContain(c);
      expect(parseOrThrow(text).policy.acls).toEqual([ruleB]);

      prev = parseOrThrow(text).policy;
      text = patchPolicy(text, { ...prev, acls: [] }, prev);
      for (const c of comments) expect(text).toContain(c);
      expect(parseOrThrow(text).policy.acls).toEqual([]);
    }
  });

  test("deleting the final rule with a trailing comma on a separate line keeps unrelated comments", () => {
    const raw = `// Company policy\n{\n  "acls": [\n    {"action":"accept","src":["*"],"dst":["*:22"]} // temporary\n    ,\n  ],\n  "tests": [/* keep these tests */]\n}`;
    const prev = parseOrThrow(raw).policy;
    const output = patchPolicy(raw, { ...prev, acls: [] }, prev);
    expect(output).toContain("// Company policy");
    expect(output).toContain('"acls": []');
    expect(output).toContain('"tests": [/* keep these tests */]');

    const inlineClosingRaw = `// Company policy\n{\n  "acls": [\n    {"action":"accept","src":["*"],"dst":["*:22"]} // temporary\n    , // closing\n  ],\n  "tests": [/* keep */]\n}`;
    const inlinePrev = parseOrThrow(inlineClosingRaw).policy;
    const inlineOut = patchPolicy(inlineClosingRaw, { ...inlinePrev, acls: [] }, inlinePrev);
    expect(inlineOut).toContain("// Company policy");
    expect(inlineOut).toContain("// closing");
    expect(inlineOut).toContain('"tests": [/* keep */]');
    expect(parseOrThrow(inlineOut).policy.acls).toEqual([]);

    const belowClosingRaw = `// Company policy\n{\n  "acls": [\n    {"action":"accept","src":["*"],"dst":["*:22"]}\n    ,\n    // closing\n  ],\n  "tests": [/* keep */]\n}`;
    const belowPrev = parseOrThrow(belowClosingRaw).policy;
    const belowOut = patchPolicy(belowClosingRaw, { ...belowPrev, acls: [] }, belowPrev);
    expect(belowOut).toContain("// Company policy");
    expect(belowOut).toContain("// closing");
    expect(belowOut).toContain('"tests": [/* keep */]');
    expect(parseOrThrow(belowOut).policy.acls).toEqual([]);

    const grantsRaw = `// Header\n{\n  "grants": [\n    {"src":["*"],"dst":["*"],"ip":["*"]}\n    ,\n  ],\n  "tests": [/* keep */]\n}`;
    const grantsPrev = parseOrThrow(grantsRaw).policy;
    const grantsOut = patchPolicy(grantsRaw, { ...grantsPrev, grants: [] }, grantsPrev);
    expect(grantsOut).toContain("// Header");
    expect(grantsOut).toContain('"grants": []');
    expect(grantsOut).toContain('"tests": [/* keep */]');
  });

  test("successive rule deletions keep a closing comment after a standalone trailing comma", () => {
    const aclsRaw = `// keep\n{\n  "acls": [\n    {"action":"accept","src":["*"],"dst":["*:22"]},\n    {"action":"accept","src":["*"],"dst":["*:80"]} // temporary\n    , // closing\n  ]\n}`;
    const p1 = parseOrThrow(aclsRaw).policy;
    const s1 = patchPolicy(aclsRaw, { ...p1, acls: [p1.acls[0]] }, p1);
    expect(s1).toContain("// keep");
    expect(s1).toContain("// closing");
    const p2 = parseOrThrow(s1).policy;
    const s2 = patchPolicy(s1, { ...p2, acls: [] }, p2);
    expect(s2).toContain("// keep");
    expect(s2).toContain("// closing");
    expect(parseOrThrow(s2).policy.acls).toEqual([]);

    const grantsRaw = `// keep\n{\n  "grants": [\n    {"src":["*"],"dst":["*"],"ip":["tcp:22"]},\n    {"src":["*"],"dst":["*"],"ip":["tcp:80"]} // temporary\n    , // closing\n  ]\n}`;
    const g1 = parseOrThrow(grantsRaw).policy;
    const gs1 = patchPolicy(grantsRaw, { ...g1, grants: [g1.grants[0]] }, g1);
    expect(gs1).toContain("// keep");
    expect(gs1).toContain("// closing");
    const g2 = parseOrThrow(gs1).policy;
    const gs2 = patchPolicy(gs1, { ...g2, grants: [] }, g2);
    expect(gs2).toContain("// keep");
    expect(gs2).toContain("// closing");
    expect(parseOrThrow(gs2).policy.grants).toEqual([]);
  });

  test("standalone closing comments before a trailing comma survive final and successive deletions", () => {
    const aclsSingle = `// keep\n{\n  "acls": [\n    {"action":"accept","src":["*"],"dst":["*:22"]}\n\n    // closing\n    ,\n  ]\n}`;
    const sp1 = parseOrThrow(aclsSingle).policy;
    const ss1 = patchPolicy(aclsSingle, { ...sp1, acls: [] }, sp1);
    expect(ss1).toContain("// keep");
    expect(ss1).toContain("// closing");
    expect(parseOrThrow(ss1).policy.acls).toEqual([]);

    const grantsSingle = `// keep\n{\n  "grants": [\n    {"src":["*"],"dst":["*"],"ip":["tcp:22"]}\n\n    // closing\n    ,\n  ]\n}`;
    const gp1 = parseOrThrow(grantsSingle).policy;
    const gs1 = patchPolicy(grantsSingle, { ...gp1, grants: [] }, gp1);
    expect(gs1).toContain("// keep");
    expect(gs1).toContain("// closing");
    expect(parseOrThrow(gs1).policy.grants).toEqual([]);

    const aclsTwo = `// keep\n{\n  "acls": [\n    {"action":"accept","src":["*"],"dst":["*:22"]},\n    {"action":"accept","src":["*"],"dst":["*:80"]}\n\n    // closing\n    ,\n  ]\n}`;
    const ap1 = parseOrThrow(aclsTwo).policy;
    const as1 = patchPolicy(aclsTwo, { ...ap1, acls: [ap1.acls[0]] }, ap1);
    expect(as1).toContain("// keep");
    expect(as1).toContain("// closing");
    const ap2 = parseOrThrow(as1).policy;
    const as2 = patchPolicy(as1, { ...ap2, acls: [] }, ap2);
    expect(as2).toContain("// keep");
    expect(as2).toContain("// closing");
    expect(parseOrThrow(as2).policy.acls).toEqual([]);

    const grantsTwo = `// keep\n{\n  "grants": [\n    {"src":["*"],"dst":["*"],"ip":["tcp:22"]},\n    {"src":["*"],"dst":["*"],"ip":["tcp:80"]}\n\n    // closing\n    ,\n  ]\n}`;
    const gtp1 = parseOrThrow(grantsTwo).policy;
    const gts1 = patchPolicy(grantsTwo, { ...gtp1, grants: [gtp1.grants[0]] }, gtp1);
    expect(gts1).toContain("// keep");
    expect(gts1).toContain("// closing");
    const gtp2 = parseOrThrow(gts1).policy;
    const gts2 = patchPolicy(gts1, { ...gtp2, grants: [] }, gtp2);
    expect(gts2).toContain("// keep");
    expect(gts2).toContain("// closing");
    expect(parseOrThrow(gts2).policy.grants).toEqual([]);
  });

  test("appending after a detached closing comment does not duplicate it", () => {
    const aclsRaw = `{\n  "acls": [\n    {"action":"accept","src":["*"],"dst":["*:22"]}\n    // note\n    ,\n  ]\n}`;
    const aclsPrev = parseOrThrow(aclsRaw).policy;
    const extra = { action: "accept", src: ["*"], dst: ["*:80"], extra: {} };
    const aclsOut = patchPolicy(
      aclsRaw,
      { ...aclsPrev, acls: [...aclsPrev.acls, extra] },
      aclsPrev,
    );
    expect(aclsOut.match(/\/\/ note/g)).toHaveLength(1);
    expect(parseOrThrow(aclsOut).policy.acls).toHaveLength(2);

    const groupsRaw = `{\n  "groups": {\n    "group:a": ["amy@"]\n    // note\n    ,\n  }\n}`;
    const groupsPrev = parseOrThrow(groupsRaw).policy;
    const groupsOut = patchPolicy(
      groupsRaw,
      { ...groupsPrev, groups: { ...groupsPrev.groups, "group:b": ["bob@"] } },
      groupsPrev,
    );
    expect(groupsOut.match(/\/\/ note/g)).toHaveLength(1);
    expect(Object.keys(parseOrThrow(groupsOut).policy.groups)).toEqual(["group:a", "group:b"]);
  });

  test("a comment before a standalone trailing comma stays with the container through appends and deletions", () => {
    const groupsRaw = `{\n  "groups": {\n    "group:a": ["amy@"]\n    // note\n    ,\n  }\n}`;
    let prev = parseOrThrow(groupsRaw).policy;
    let text = patchPolicy(
      groupsRaw,
      { ...prev, groups: { ...prev.groups, "group:b": ["bob@"] } },
      prev,
    );
    expect(text.match(/\/\/ note/g)).toHaveLength(1);
    prev = parseOrThrow(text).policy;
    text = patchPolicy(text, { ...prev, groups: { "group:b": ["bob@"] } }, prev);
    expect(text).toContain("// note");
    expect(parseOrThrow(text).policy.groups).toEqual({ "group:b": ["bob@"] });

    const sameLine = `{\n  "groups": {\n    "group:a": ["amy@"]\n    // note\n    , }\n}`;
    const sameLinePrev = parseOrThrow(sameLine).policy;
    const sameLineOut = patchPolicy(sameLine, { ...sameLinePrev, groups: {} }, sameLinePrev);
    expect(sameLineOut).toContain("// note");
    expect(sameLineOut).toContain('"groups"');

    const both = `{\n  "acls": [\n    {"action":"accept","src":["*"],"dst":["*:22"]}\n    // before\n    , // after\n  ]\n}`;
    const bothPrev = parseOrThrow(both).policy;
    const bothOut = patchPolicy(both, { ...bothPrev, acls: [] }, bothPrev);
    expect(bothOut).toContain("// before\n");
    expect(bothOut).toContain("// after");
    expect(bothOut).not.toContain("// before // after");
    expect(parseOrThrow(bothOut).policy.acls).toEqual([]);
  });

  test("empty-container header comments stay separate with every line ending", () => {
    for (const eol of ["\n", "\r\n", "\r"]) {
      const raw = `{${eol}  "acls": [ // top${eol}    // header${eol}  ]${eol}}`;
      const prev = parseOrThrow(raw).policy;
      const rule = { action: "accept", src: ["*"], dst: ["*:22"], extra: {} };
      const added = patchPolicy(raw, { ...prev, acls: [rule] }, prev);
      const prev2 = parseOrThrow(added).policy;
      const removed = patchPolicy(added, { ...prev2, acls: [] }, prev2);
      expect(removed).toContain(`// top${eol}    // header`);
      expect(parseOrThrow(removed).policy.acls).toEqual([]);
    }
  });

  test("reordering duplicate rules keeps an inline line comment from swallowing the next rule", () => {
    const rule = `{"action":"accept","src":["*"],"dst":["*:22"]}`;
    const raw = `{ // guard\n  "acls": [${rule},\n    ${rule} // temporary\n    // note\n    ,\n  ]\n}`;
    const prev = parseOrThrow(raw).policy;
    const output = patchPolicy(raw, { ...prev, acls: [prev.acls[1], prev.acls[0]] }, prev);
    expect(output).toContain("// guard");
    expect(output).toContain("// temporary");
    expect(output).toContain("// note");
    expect(parseOrThrow(output).policy.acls).toHaveLength(2);
  });

  test("unrelated edits leave whitespace inside already-empty access arrays verbatim", () => {
    const raw = `{\n  "acls": [\n  ],\n  "grants": [  ],\n  "groups": {"group:a":[]}\n}`;
    const prev = parseOrThrow(raw).policy;
    const next = setUserGroups(prev, "amy", ["group:a"]);
    const output = patchPolicy(raw, next, prev);
    expect(output).toBe(raw.replace('"group:a":[]', '"group:a":["amy@"]'));
  });

  test("deleting a commented group, tag, or route keeps unrelated policy comments", () => {
    const groupsRaw = `// policy\n{\n  "groups": {\n    "group:a": [ // owners\n      "amy@"\n    ],\n    "group:b": ["bob@"]\n  },\n  "acls": [/* deny */]\n}`;
    const gPrev = parseOrThrow(groupsRaw).policy;
    const gNext = { ...gPrev, groups: { "group:b": gPrev.groups["group:b"] } };
    const gOut = patchPolicy(groupsRaw, gNext, gPrev);
    expect(gOut).toContain("// policy");
    expect(gOut).toContain("/* deny */");
    expect(gOut).not.toContain('"group:a"');
    expect(parseOrThrow(gOut).policy.groups).toEqual({ "group:b": ["bob@"] });

    const tagsRaw = `// policy\n{\n  "tagOwners": {\n    "tag:a": [ // web\n      "amy@"\n    ],\n    "tag:b": ["bob@"]\n  },\n  "acls": [/* deny */]\n}`;
    const tPrev = parseOrThrow(tagsRaw).policy;
    const tNext = { ...tPrev, tagOwners: { "tag:b": tPrev.tagOwners["tag:b"] } };
    const tOut = patchPolicy(tagsRaw, tNext, tPrev);
    expect(tOut).toContain("// policy");
    expect(tOut).toContain("/* deny */");
    expect(tOut).not.toContain('"tag:a"');
    expect(parseOrThrow(tOut).policy.tagOwners).toEqual({ "tag:b": ["bob@"] });

    const routesRaw = `// policy\n{\n  "autoApprovers": {\n    "routes": {\n      "10.0.0.0/8": [ // corp\n        "amy@"\n      ],\n      "192.168.0.0/16": ["bob@"]\n    }\n  },\n  "acls": [/* deny */]\n}`;
    const rPrev = parseOrThrow(routesRaw).policy;
    const rNext = {
      ...rPrev,
      autoApprovers: {
        ...rPrev.autoApprovers,
        routes: { "192.168.0.0/16": rPrev.autoApprovers.routes["192.168.0.0/16"] },
      },
    };
    const rOut = patchPolicy(routesRaw, rNext, rPrev);
    expect(rOut).toContain("// policy");
    expect(rOut).toContain("/* deny */");
    expect(rOut).not.toContain('"10.0.0.0/8"');
    expect(parseOrThrow(rOut).policy.autoApprovers.routes).toEqual({
      "192.168.0.0/16": ["bob@"],
    });
  });

  test("autoApprovers subsection headers survive full add/add/delete/delete lifecycles", () => {
    let exitText = `{\n  "autoApprovers": {\n    "exitNode": [ // header\n    ]\n  }\n}`;
    let prev = parseOrThrow(exitText).policy;
    exitText = patchPolicy(
      exitText,
      { ...prev, autoApprovers: { ...prev.autoApprovers, exitNode: ["amy@"] } },
      prev,
    );
    prev = parseOrThrow(exitText).policy;
    exitText = patchPolicy(
      exitText,
      { ...prev, autoApprovers: { ...prev.autoApprovers, exitNode: ["amy@", "bob@"] } },
      prev,
    );
    prev = parseOrThrow(exitText).policy;
    exitText = patchPolicy(
      exitText,
      { ...prev, autoApprovers: { ...prev.autoApprovers, exitNode: ["bob@"] } },
      prev,
    );
    prev = parseOrThrow(exitText).policy;
    exitText = patchPolicy(
      exitText,
      { ...prev, autoApprovers: { ...prev.autoApprovers, exitNode: [] } },
      prev,
    );
    expect(exitText).toContain("// header");
    expect(exitText).toContain('"exitNode"');

    let routeText = `{\n  "autoApprovers": {\n    "routes": { // header\n    }\n  }\n}`;
    prev = parseOrThrow(routeText).policy;
    routeText = patchPolicy(
      routeText,
      {
        ...prev,
        autoApprovers: { ...prev.autoApprovers, routes: { "10.0.0.0/8": ["amy@"] } },
      },
      prev,
    );
    prev = parseOrThrow(routeText).policy;
    routeText = patchPolicy(
      routeText,
      {
        ...prev,
        autoApprovers: {
          ...prev.autoApprovers,
          routes: { "10.0.0.0/8": ["amy@"], "192.168.0.0/16": ["bob@"] },
        },
      },
      prev,
    );
    prev = parseOrThrow(routeText).policy;
    routeText = patchPolicy(
      routeText,
      {
        ...prev,
        autoApprovers: { ...prev.autoApprovers, routes: { "192.168.0.0/16": ["bob@"] } },
      },
      prev,
    );
    prev = parseOrThrow(routeText).policy;
    routeText = patchPolicy(
      routeText,
      { ...prev, autoApprovers: { ...prev.autoApprovers, routes: {} } },
      prev,
    );
    expect(routeText).toContain("// header");
    expect(routeText).toContain('"routes"');
  });

  test("CR-only policies keep CR separators when inserting entries", () => {
    const raw = '{\r  "groups":{\r    "group:a":[]\r  }\r}';
    const next = setUserGroups(parseOrThrow(raw).policy, "bob", ["group:b"]);
    const output = patchPolicy(raw, next);
    expect(output).not.toContain("\n");
    expect(output).toContain('\r    "group:b": ["bob@"]');
    expect(parseOrThrow(output).policy).toEqual(next);
  });

  test("deleting a section does not move an explicitly empty sibling", () => {
    const raw = `{
  "groups": { "group:eng": ["amy@"] },
  "acls": [ /* deny all */ ],
  // additional checks
  "tests": []
}`;
    const { policy } = parseOrThrow(raw);
    policy.groups = {};
    expect(patchPolicy(raw, policy)).toBe(
      raw.replace('\n  "groups": { "group:eng": ["amy@"] },', ""),
    );
  });

  test("removing the last access rule or grant keeps an explicitly empty array", () => {
    const raw = `{
  // deny-by-default after removal
  "acls": [
    { "action": "accept", "src": ["*"], "dst": ["*:22"] }
  ]
}`;
    const prev = parseOrThrow(raw).policy;
    const next = { ...prev, acls: [] };
    const output = patchPolicy(raw, next, prev);
    expect(output).toContain('"acls": []');
    expect(output).toContain("// deny-by-default after removal");
    expect(JSON.parse(output.replace(/\/\/.*$/gm, ""))).toEqual({ acls: [] });

    const grantsRaw = `{\n  "grants": [{ "src": ["*"], "dst": ["*"], "ip": ["*"] }]\n}`;
    const grantsPrev = parseOrThrow(grantsRaw).policy;
    const grantsOut = patchPolicy(grantsRaw, { ...grantsPrev, grants: [] }, grantsPrev);
    expect(JSON.parse(grantsOut)).toEqual({ grants: [] });
  });

  test("removing the last entry drops only non-access emptied sections", () => {
    const raw = `{
      "hosts": { "office": "100.64.0.0/24" },
      "acls": [{ "src": ["amy@"], "dst": ["*:22"] }],
      "autoApprovers": { "routes": { "10.0.0.0/8": ["amy@"] }, "exitNode": [/* admin */ "bob@"] },
      // keep these tests
      "tests": [],
    }`;
    const { policy: next } = parseOrThrow(raw);
    next.hosts = {};
    next.acls = [];
    next.autoApprovers.routes = {};
    const partial = patchPolicy(raw, next);
    expect(parseOrThrow(partial).policy.keyOrder).toEqual(["acls", "autoApprovers", "tests"]);
    expect(partial).toContain('"acls": []');
    expect(partial).not.toContain('"routes"');
    expect(partial).toContain('"exitNode": [/* admin */ "bob@"]');
    next.autoApprovers.exitNode = [];
    const output = patchPolicy(partial, next);
    expect(parseOrThrow(output).policy.keyOrder).toEqual(["acls", "tests"]);
    expect(output).toContain('// keep these tests\n      "tests": [],');
  });

  test("emptying one autoApprovers subsection keeps an untouched empty sibling", () => {
    const routesRaw = `{
  "autoApprovers": {
    "routes": { /* reserved for office routes */ },
    "exitNode": ["amy@"]
  }
}`;
    const routesPrev = parseOrThrow(routesRaw).policy;
    const routesOut = patchPolicy(
      routesRaw,
      { ...routesPrev, autoApprovers: { ...routesPrev.autoApprovers, exitNode: [] } },
      routesPrev,
    );
    expect(routesOut).toContain('"routes": { /* reserved for office routes */ }');
    expect(routesOut).not.toContain('"exitNode"');

    const exitRaw = `{
  "autoApprovers": {
    "routes": { "10.0.0.0/8": ["amy@"] },
    "exitNode": [ /* reserved */ ]
  }
}`;
    const exitPrev = parseOrThrow(exitRaw).policy;
    const exitOut = patchPolicy(
      exitRaw,
      { ...exitPrev, autoApprovers: { ...exitPrev.autoApprovers, routes: {} } },
      exitPrev,
    );
    expect(exitOut).toContain('"exitNode": [ /* reserved */ ]');
    expect(exitOut).not.toContain('"routes"');
  });

  test("inline root and block comments do not distort nested sibling indentation", () => {
    const raw = `/*\n        "not": "indent"\n*/\n{"groups":{\n    "group:a":[]\n  }}`;
    const next = setUserGroups(parseOrThrow(raw).policy, "bob", ["group:b"]);
    const output = patchPolicy(raw, next);
    expect(output).toContain('    "group:a":[],\n    "group:b": ["bob@"]');
    expect(output).not.toContain('        "group:b"');
  });

  test("mixed line endings keep blank lines and untouched comment indentation", () => {
    const raw = '{"groups":{\r\n  "group:a":[], // a\n\n  // b\n  "group:b":[]}}';
    const next = setUserGroups(parseOrThrow(raw).policy, "carol", ["group:c"]);
    const output = patchPolicy(raw, next);
    expect(output).toContain("// a\n\n  // b\n");
    expect(parseOrThrow(output).policy).toEqual(next);
  });

  test("new entries follow tab indentation and trailing commas", () => {
    const raw = `{\n\t"groups": {\n\t\t"group:eng": ["amy@"], // engineers\n\t},\n}`;
    const next = setUserGroups(parseOrThrow(raw).policy, "bob", ["group:ops"]);
    const output = patchPolicy(raw, next);
    expect(output).toContain('// engineers\n\t\t"group:ops": ["bob@"],');
    expect(parseOrThrow(output).policy).toEqual(next);
  });

  test.each(["", "  \n", "{broken", "[]"])("falls back to serialization for %j", (raw) => {
    const { policy } = parseOrThrow(POLICY);
    expect(patchPolicy(raw, policy)).toBe(serializePolicy(policy));
  });
});

describe("parsePolicy", () => {
  test("parses an empty policy into an empty model", () => {
    const result = parseOrThrow("");
    expect(result.policy).toEqual({
      groups: {},
      tagOwners: {},
      hosts: {},
      acls: [],
      ssh: [],
      grants: [],
      autoApprovers: { routes: {}, exitNode: [], extra: {} },
      extra: {},
      keyOrder: [],
    });
    expect(result.hasComments).toBe(false);
  });

  test("does not report comments for a policy that only has trailing commas", () => {
    const result = parseOrThrow(`{
      "groups": { "group:eng": ["alice@"], },
    }`);

    expect(result.hasComments).toBe(false);
  });

  test("parses HuJSON with comments and trailing commas", () => {
    const result = parseOrThrow(`{
      "groups": { "group:eng": ["alice@"], }, // a comment
    }`);

    expect(result.policy.groups).toEqual({ "group:eng": ["alice@"] });
    expect(result.hasComments).toBe(true);
  });

  test("parses every known section", () => {
    const { policy } = parseOrThrow(POLICY);

    expect(policy.groups).toEqual({
      "group:eng": ["alice@", "bob@"],
      "group:ops": ["ops@"],
    });
    expect(policy.tagOwners).toEqual({ "tag:server": ["group:ops"] });
    expect(policy.hosts).toEqual({ office: "100.64.0.0/24" });
    expect(policy.acls).toEqual([
      { action: "accept", src: ["group:eng"], dst: ["tag:server:22"], extra: {} },
    ]);
    expect(policy.ssh).toEqual([
      {
        action: "check",
        src: ["group:ops"],
        dst: ["tag:server"],
        users: ["root"],
        checkPeriod: "12h",
        extra: {},
      },
    ]);
    expect(policy.grants).toEqual([
      { src: ["group:eng"], dst: ["tag:server"], ip: ["tcp:443"], via: [], extra: {} },
    ]);
    expect(policy.autoApprovers).toEqual({
      routes: { "10.0.0.0/8": ["group:ops"] },
      exitNode: ["tag:exit"],
      extra: {},
    });
  });

  test("reads and writes grant via tags", () => {
    const { policy } = parseOrThrow(`{
      "grants": [{ "src": ["group:eng"], "dst": ["10.0.0.0/8"], "ip": ["*"], "via": ["tag:router"] }]
    }`);

    expect(policy.grants[0].via).toEqual(["tag:router"]);
    expect(policy.grants[0].extra).toEqual({});
    expect(serializePolicy(policy)).toContain(`"via": ["tag:router"]`);
    expect(
      serializePolicy({ ...policy, grants: [{ ...policy.grants[0], via: [] }] }),
    ).not.toContain(`"via"`);
  });

  test("keeps grant app capabilities as they were written", () => {
    const { policy } = parseOrThrow(`{
      "grants": [
        { "src": ["*"], "dst": ["tag:web"], "app": { "example.com/cap/web": [{ "admin": true }] } }
      ]
    }`);

    expect(policy.grants[0].ip).toEqual([]);
    expect(policy.grants[0].extra).toEqual({
      app: { "example.com/cap/web": [{ admin: true }] },
    });
    expect(serializePolicy(policy)).toContain(`"example.com/cap/web"`);
    expect(serializePolicy(policy)).not.toContain(`"ip"`);
  });

  test("keeps rule actions and unknown rule keys as they were written", () => {
    const { policy } = parseOrThrow(`{
      "acls": [
        { "action": "deny", "src": ["group:eng"], "dst": ["tag:server:22"], "srcPosture": ["posture:latest"] }
      ],
      "ssh": [
        { "action": "reject", "src": ["group:ops"], "dst": ["tag:server"], "users": ["root"], "acceptEnv": ["TERM"] }
      ]
    }`);

    expect(policy.acls[0].action).toBe("deny");
    expect(policy.acls[0].extra).toEqual({ srcPosture: ["posture:latest"] });
    expect(policy.ssh[0].action).toBe("reject");
    expect(policy.ssh[0].extra).toEqual({ acceptEnv: ["TERM"] });

    // An action the editor does not know must survive a round trip: rewriting
    // it as "accept" would widen the policy behind the operator's back.
    const serialized = serializePolicy(policy);
    expect(serialized).toContain('"action": "deny"');
    expect(serialized).toContain('"srcPosture": ["posture:latest"]');
    expect(serialized).toContain('"acceptEnv": ["TERM"]');
  });

  test("keeps unknown top-level keys in extra", () => {
    const { policy } = parseOrThrow(POLICY);
    expect(policy.extra).toEqual({
      nodeAttrs: [{ target: ["*"], attr: ["funnel"] }],
    });
  });

  test("reports where invalid JSON goes wrong", () => {
    const result = parsePolicy(`{\n  "acls": [ }`);
    if (result.ok) throw new Error("expected a parse error");

    expect(result.error).toBe("Value expected at line 2, column 13");
    expect(result.diagnostics[0]).toEqual({ from: 14, to: 15, message: "Value expected" });
  });

  test("rejects a policy that is not an object", () => {
    const result = parsePolicy("[]");
    expect(result).toEqual({
      ok: false,
      error: "The policy must be a JSON object",
      diagnostics: [{ from: 0, to: 2, message: "The policy must be a JSON object" }],
    });
  });

  test("tolerates sections with the wrong shape", () => {
    const { policy } = parseOrThrow(`{ "groups": "nope", "acls": { "a": 1 }, "hosts": [] }`);
    expect(policy.groups).toEqual({});
    expect(policy.acls).toEqual([]);
    expect(policy.hosts).toEqual({});
  });

  test("does not treat trailing-comma-like text inside strings as syntax", () => {
    const { policy } = parseOrThrow(`{ "custom": "keep ,} and ,] intact" }`);
    expect(policy.extra.custom).toBe("keep ,} and ,] intact");
  });
});

describe("formatPolicy", () => {
  test("formats HuJSON and keeps comments and trailing commas", () => {
    const result = formatPolicy(
      `{\n"groups":{\n"group:eng":["alice@",],\n},// team\n"acls":[\n]\n}`,
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.value).toContain("// team");
    expect(result.value).toContain('  "groups": {');
    expect(result.value).toContain('    "group:eng": ["alice@",],');
    expect(result.value.endsWith("\n")).toBe(true);
    expect(parsePolicy(result.value).ok).toBe(true);

    const formattedAgain = formatPolicy(result.value);
    expect(formattedAgain).toEqual(result);
  });

  test("keeps blank lines and inline arrays", () => {
    const result = formatPolicy(
      `{\n"groups": { "group:eng": ["alice@", "bob@"] },\n\n"acls": [\n// engineers\n{ "action": "accept", "src": ["group:eng"], "dst": ["*:*"] },\n\n{ "action": "accept", "src": ["*"], "dst": ["*:22"] },\n],\n}\n`,
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.value).toBe(
      `{\n  "groups": { "group:eng": ["alice@", "bob@"] },\n\n  "acls": [\n    // engineers\n    { "action": "accept", "src": ["group:eng"], "dst": ["*:*"] },\n\n    { "action": "accept", "src": ["*"], "dst": ["*:22"] },\n  ],\n}\n`,
    );
  });

  test("removes padding inside arrays, but not inside strings or comments", () => {
    const result = formatPolicy(`{ "hosts": [ "a [ b ]", [ ] ], /* [ c ] */ "x": [ // d\n1 ] }`);
    expect(result).toEqual({
      ok: true,
      value: `{ "hosts": ["a [ b ]", []], /* [ c ] */ "x": [ // d\n    1] }\n`,
    });
  });

  test("does not format an empty policy", () => {
    expect(formatPolicy("  \n").ok).toBe(false);
  });

  test("does not format invalid input", () => {
    expect(formatPolicy(`{ "groups": [ }`).ok).toBe(false);
  });
});

describe("serializePolicy", () => {
  test("round-trips a policy without losing data", () => {
    const { policy } = parseOrThrow(POLICY);
    const { policy: again } = parseOrThrow(serializePolicy(policy));
    expect(again).toEqual(policy);
  });

  test("keeps rules on a single line and preserves key order", () => {
    const { policy } = parseOrThrow(POLICY);
    const output = serializePolicy(policy);

    expect(output).toContain(
      `    { "action": "accept", "src": ["group:eng"], "dst": ["tag:server:22"] }`,
    );
    expect(output.indexOf(`"groups"`)).toBeLessThan(output.indexOf(`"tagOwners"`));
    expect(output.endsWith("\n")).toBe(true);
  });

  test("omits empty sections", () => {
    const { policy } = parseOrThrow(`{ "groups": { "group:eng": ["alice@"] } }`);
    const output = serializePolicy(policy);

    expect(output).toContain(`"groups"`);
    expect(output).not.toContain(`"acls"`);
    expect(output).not.toContain(`"hosts"`);
  });

  test("writes unknown keys back out", () => {
    const { policy } = parseOrThrow(POLICY);
    expect(serializePolicy(policy)).toContain(`"nodeAttrs"`);
  });

  test("drops auto approvers once both lists are empty", () => {
    const { policy } = parseOrThrow(POLICY);
    const output = serializePolicy({
      ...policy,
      autoApprovers: { routes: {}, exitNode: [], extra: {} },
    });

    expect(output).not.toContain(`"autoApprovers"`);
  });

  test("keeps the original top-level section order", () => {
    const { policy } = parseOrThrow(`{
      "ssh": [{ "action": "accept", "src": ["group:ops"], "dst": ["tag:server"], "users": ["root"] }],
      "hosts": { "office": "100.64.0.0/24" },
      "groups": { "group:eng": ["alice@"] }
    }`);
    const output = serializePolicy(policy);

    expect(output.indexOf(`"ssh"`)).toBeLessThan(output.indexOf(`"hosts"`));
    expect(output.indexOf(`"hosts"`)).toBeLessThan(output.indexOf(`"groups"`));
  });

  test("appends a section that did not exist before", () => {
    const { policy } = parseOrThrow(`{ "hosts": { "office": "100.64.0.0/24" } }`);
    const output = serializePolicy({
      ...policy,
      groups: { "group:eng": ["alice@"] },
    });

    expect(output.indexOf(`"hosts"`)).toBeLessThan(output.indexOf(`"groups"`));
  });
});

describe("group membership", () => {
  test("finds the groups a user belongs to", () => {
    const { policy } = parseOrThrow(POLICY);
    expect(groupsForUser(policy, "alice")).toEqual(["group:eng"]);
    expect(groupsForUser(policy, "ops")).toEqual(["group:ops"]);
    expect(groupsForUser(policy, "nobody")).toEqual([]);
  });

  test("adds a user to a group without reordering the existing members", () => {
    const { policy } = parseOrThrow(POLICY);
    const next = setUserGroups(policy, "ops", ["group:eng", "group:ops"]);

    expect(next.groups["group:eng"]).toEqual(["alice@", "bob@", "ops@"]);
    expect(next.groups["group:ops"]).toEqual(["ops@"]);
  });

  test("removes a user from groups that are no longer selected", () => {
    const { policy } = parseOrThrow(POLICY);
    const next = setUserGroups(policy, "alice", []);

    expect(next.groups["group:eng"]).toEqual(["bob@"]);
  });

  test("creates a group that does not exist yet", () => {
    const { policy } = parseOrThrow(POLICY);
    const next = setUserGroups(policy, "alice", ["group:eng", "group:new"]);

    expect(next.groups["group:new"]).toEqual(["alice@"]);
  });

  test("is a no-op when membership does not change", () => {
    const { policy } = parseOrThrow(POLICY);
    const next = setUserGroups(policy, "alice", ["group:eng"]);

    expect(next.groups).toEqual(policy.groups);
  });
});

describe("catalog helpers", () => {
  test("suggests groups, tags, hosts and users as sources", () => {
    const { policy } = parseOrThrow(POLICY);
    const sources = policySources(policy, ["alice", "ops"]);

    expect(sources).toEqual(
      expect.arrayContaining(["group:eng", "tag:server", "office", "alice@", "ops@"]),
    );
  });

  test("suggests autogroups only where they are valid", () => {
    const { policy } = parseOrThrow(POLICY);

    expect(policySources(policy, [])).toContain("autogroup:member");
    expect(policyDestinations(policy, [])).toContain("autogroup:internet");
    expect(policyDestinations(policy, [])).not.toContain("autogroup:member");
  });

  test("normalizes user references", () => {
    expect(asUserReference("alice")).toBe("alice@");
    expect(asUserReference("alice@")).toBe("alice@");
  });
});

describe("destination ports", () => {
  test("appends :* when no port is given", () => {
    expect(withDefaultPort("tag:web")).toBe("tag:web:*");
    expect(withDefaultPort("group:eng")).toBe("group:eng:*");
    expect(withDefaultPort("autogroup:internet")).toBe("autogroup:internet:*");
    expect(withDefaultPort("alice@")).toBe("alice@:*");
    expect(withDefaultPort("office")).toBe("office:*");
    expect(withDefaultPort("*")).toBe("*:*");
    expect(withDefaultPort("100.64.0.0/24")).toBe("100.64.0.0/24:*");
  });

  test("leaves an existing port spec alone", () => {
    expect(withDefaultPort("tag:web:*")).toBe("tag:web:*");
    expect(withDefaultPort("tag:web:80")).toBe("tag:web:80");
    expect(withDefaultPort("tag:web:80,443")).toBe("tag:web:80,443");
    expect(withDefaultPort("tag:web:8000-8080")).toBe("tag:web:8000-8080");
    expect(withDefaultPort("tag:web:22,8000-8080")).toBe("tag:web:22,8000-8080");
    expect(withDefaultPort("*:*")).toBe("*:*");
  });

  test("treats a bare IPv6 address as unported", () => {
    expect(withDefaultPort("fd7a:115c:a1e0::1")).toBe("fd7a:115c:a1e0::1:*");
    expect(withDefaultPort("fd7a::1")).toBe("fd7a::1:*");
    expect(withDefaultPort("fd7a::/48")).toBe("fd7a::/48:*");
  });

  test("keeps the port of a bracketless IPv6 destination", () => {
    // Headscale splits on the last colon, so this is `fd7a::1` on port 22 and
    // appending `:*` would change which port the rule opens.
    expect(withDefaultPort("fd7a::1:22")).toBe("fd7a::1:22");
    expect(withDefaultPort("fd7a:115c:a1e0::1:80,443")).toBe("fd7a:115c:a1e0::1:80,443");
    expect(hasPortSpec("fd7a::1:22")).toBe(true);
  });

  test("leaves a bracketed IPv6 destination alone", () => {
    expect(withDefaultPort("[fd7a:115c:a1e0::1]:22")).toBe("[fd7a:115c:a1e0::1]:22");
  });

  test("trims and ignores empty input", () => {
    expect(withDefaultPort("  tag:web  ")).toBe("tag:web:*");
    expect(withDefaultPort("   ")).toBe("");
  });

  test("reports whether a port spec is present", () => {
    expect(hasPortSpec("tag:web:80")).toBe(true);
    expect(hasPortSpec("group:eng:*")).toBe(true);
    expect(hasPortSpec("100.64.0.1:22")).toBe(true);
    expect(hasPortSpec("tag:web")).toBe(false);
    expect(hasPortSpec("fd7a::1")).toBe(false);
    expect(hasPortSpec("alice@")).toBe(false);
  });
});

describe("validation", () => {
  test("accepts well-formed names", () => {
    expect(isValidGroupName("group:eng-team")).toBe(true);
    expect(isValidTagName("tag:web-01")).toBe(true);
    expect(isValidHostName("office-2")).toBe(true);
  });

  test("rejects malformed names", () => {
    expect(isValidGroupName("eng")).toBe(false);
    expect(isValidGroupName("group:")).toBe(false);
    expect(isValidGroupName("group:Eng")).toBe(false);
    expect(isValidTagName("group:eng")).toBe(false);
    expect(isValidHostName("tag:web")).toBe(false);
  });

  test("accepts only IP prefixes as routes", () => {
    expect(isValidRoute("10.0.0.0/8")).toBe(true);
    expect(isValidRoute("fd7a:115c:a1e0::/48")).toBe(true);
    expect(isValidRoute("10.0.0.1")).toBe(false);
    expect(isValidRoute("10.0.0.0/33")).toBe(false);
    expect(isValidRoute("tag:router/8")).toBe(false);
    expect(isValidRoute("10.0.0.999/8")).toBe(false);
    expect(isValidRoute("fd7a::/129")).toBe(false);
    expect(isValidRoute("fd7a::/999")).toBe(false);
  });
});
