// ISC-117, 118, 119: a pattern opens from a raycast:// deeplink (launchContext), every pattern row
// can save a Quicklink to it, and a bad or missing name says so instead of crashing.
import { beforeEach, describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fake, resetFake, tmp } from "./raycast-mock";
import { elements, typeName, until } from "./render-harness";
import { render } from "./render-harness";

const { parsePatternLaunch, quicklinkName, PATTERN_COMMAND, NAME_MAX } = await import("../lib/deeplink");
const Search = (await import("../src/search")).default;
const manifest = (await import("../package.json")).default as { name: string; commands: { name: string }[] };

const FAKE = join(import.meta.dir, "fake-fabric.sh");

describe("parsePatternLaunch", () => {
  test("no context is an ordinary launch", () => {
    expect(parsePatternLaunch(undefined)).toEqual({ kind: "none" });
    expect(parsePatternLaunch(null)).toEqual({ kind: "none" });
  });

  test("a plain name is a pattern launch, trimmed", () => {
    expect(parsePatternLaunch({ pattern: "summarize" })).toEqual({ kind: "pattern", name: "summarize" });
    expect(parsePatternLaunch({ pattern: "  extract_wisdom " })).toEqual({ kind: "pattern", name: "extract_wisdom" });
    expect(parsePatternLaunch({ pattern: "a.b-c_1" })).toEqual({ kind: "pattern", name: "a.b-c_1" });
  });

  // Every refusal names why, so the toast can say it; none throws.
  test.each([
    ["a string context", "summarize", "not an object"],
    ["an array context", ["summarize"], "not an object"],
    ["a number context", 7, "not an object"],
    ["no pattern key", { name: "summarize" }, "names no pattern"],
    ["an empty name", { pattern: "" }, "names no pattern"],
    ["a blank name", { pattern: "   " }, "names no pattern"],
    ["a non-string name", { pattern: 42 }, "Not a pattern name: 42"],
    ["a null name", { pattern: null }, "Not a pattern name: null"],
    ["a path", { pattern: "../../etc/passwd" }, "Not a pattern name"],
    ["an absolute path", { pattern: "/tmp/evil.md" }, "Not a pattern name"],
    ["a flag", { pattern: "--config=x" }, "Not a pattern name"],
    ["a dot-dot inside", { pattern: "a..b" }, "Not a pattern name"],
    ["a space inside", { pattern: "two words" }, "Not a pattern name"],
    ["shell text", { pattern: "$(touch x)" }, "Not a pattern name"],
    ["a name past NAME_MAX", { pattern: "a".repeat(NAME_MAX + 1) }, "Not a pattern name"],
  ])("%s is refused", (_, ctx, why) => {
    const got = parsePatternLaunch(ctx);
    expect(got.kind).toBe("invalid");
    expect(got.kind === "invalid" ? got.shown : "").toContain(why);
  });

  test("the shown text is one bounded line, whatever the link carried", () => {
    const got = parsePatternLaunch({ pattern: `x\n\u0007${"y".repeat(500)}` });
    const shown = got.kind === "invalid" ? got.shown : "";
    expect([...shown].filter((c) => c.charCodeAt(0) < 0x20)).toEqual([]);
    expect(shown.length).toBeLessThan(100);
  });

  test("a context JSON.stringify can't handle still comes back invalid", () => {
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(parsePatternLaunch({ pattern: cyclic }).kind).toBe("invalid");
    expect(parsePatternLaunch({ pattern: 10n }).kind).toBe("invalid");
  });
});

describe("the link and the Quicklink", () => {
  test("the link opens Run Fabric Pattern, the command the manifest names search", () => {
    // Pinned literally: every saved Quicklink holds this URL, so a rename here would break them all.
    expect(PATTERN_COMMAND).toBe("search");
    expect(manifest.commands.find((c) => c.name === PATTERN_COMMAND)).toMatchObject({ title: "Run Fabric Pattern" });
  });

  test("a name of exactly NAME_MAX characters is still a pattern", () => {
    expect(parsePatternLaunch({ pattern: "a".repeat(NAME_MAX) }).kind).toBe("pattern");
  });

  test("Quicklink names read Fabric: <pattern>", () => {
    expect(quicklinkName("summarize")).toBe("Fabric: summarize");
  });
});

const patterns = [
  { name: "summarize", description: "Summarize.", own: false },
  { name: "extract_wisdom", description: "Wisdom.", own: false },
];
const listProps = (tree: unknown) =>
  elements(tree).find((e) => typeName(e) === "List")!.props as {
    searchText: string;
    selectedItemId?: string;
    onSearchTextChange: (t: string) => void;
  };

describe("Run Fabric Pattern opened from a link", () => {
  beforeEach(() => {
    resetFake();
    fake.prefs = { fabricPath: FAKE, saveFolder: tmp, defaultOutput: "clipboard" };
    fake.promiseData = { patterns, sessions: [] };
  });

  test("every pattern row offers Create Quicklink, whose link opens that pattern again", () => {
    const v = render(Search, undefined as never);
    const links = elements(v.tree).filter((e) => typeName(e) === "Action.CreateQuicklink");
    expect(links.length).toBe(patterns.length);
    for (const el of links) {
      const q = el.props.quicklink as { name: string; link: string };
      const url = new URL(q.link);
      expect(`${url.protocol}//${url.host}${url.pathname}`).toBe(
        "raycast://extensions/michaelhixon/fabric-patterns/search",
      );
      // Round trip: what the link carries is what the command reads.
      const back = parsePatternLaunch(JSON.parse(url.searchParams.get("context")!));
      expect(back.kind).toBe("pattern");
      expect(q.name).toBe(quicklinkName(back.kind === "pattern" ? back.name : "?"));
    }
    expect(links.map((el) => (el.props.quicklink as { name: string }).name).sort()).toEqual([
      "Fabric: extract_wisdom",
      "Fabric: summarize",
    ]);
  });

  test("a link to an installed pattern lands on its row, searched and selected", () => {
    const v = render(Search, { launchContext: { pattern: "extract_wisdom" } } as never);
    expect(listProps(v.tree).searchText).toBe("extract_wisdom");
    expect(listProps(v.tree).selectedItemId).toBe("pattern:extract_wisdom");
    expect(fake.toasts).toEqual([]);
  });

  // ISC-117.1: a link or Quicklink hotkey opens the pattern and waits for ↵. The input it reads on
  // mount (here the clipboard) goes nowhere until Michael acts (fleet t93 follow-up, 2026-11-25).
  test("a link never starts a run on its own: no fabric call, no Result, nothing copied", async () => {
    const log = join(tmp, `link-norun-${Math.random().toString(36).slice(2)}`);
    const saved = process.env.FAKE_FABRIC_LOG;
    process.env.FAKE_FABRIC_LOG = log;
    fake.clipboard = "harmless clipboard text";
    try {
      const v = render(Search, { launchContext: { pattern: "extract_wisdom" } } as never);
      await until(() => listProps(v.tree).selectedItemId === "pattern:extract_wisdom");
      await Bun.sleep(300); // past the mount effects (input read, usage load) and the row landing
      expect(existsSync(log) ? readFileSync(log, "utf8") : "fabric never called").toBe("fabric never called");
      expect(fake.nav.pushed).toEqual([]);
      expect([fake.copied, fake.pasted]).toEqual([[], []]);
      v.unmount();
    } finally {
      if (saved === undefined) delete process.env.FAKE_FABRIC_LOG;
      else process.env.FAKE_FABRIC_LOG = saved;
    }
  });

  test("a plain launch selects nothing and starts with an empty search", () => {
    const v = render(Search, undefined as never);
    expect(listProps(v.tree).searchText).toBe("");
    expect(listProps(v.tree).selectedItemId).toBeUndefined();
    expect(fake.toasts).toEqual([]);
  });

  test("a link to a pattern fabric doesn't list says so once and shows the whole list", async () => {
    const v = render(Search, { launchContext: { pattern: "nope_xyz" } } as never);
    await until(() => fake.toasts.length > 0);
    expect(fake.toasts).toEqual([expect.objectContaining({ style: "failure", title: "No pattern named nope_xyz" })]);
    expect(listProps(v.tree).searchText).toBe("");
    expect(listProps(v.tree).selectedItemId).toBeUndefined();
    // Typing doesn't bring the toast back.
    listProps(v.tree).onSearchTextChange("sum");
    expect(fake.toasts.length).toBe(1);
  });

  test("a malformed link shows why, and the list still renders", async () => {
    const v = render(Search, { launchContext: { pattern: "../etc/passwd" } } as never);
    await until(() => fake.toasts.length > 0);
    expect(fake.toasts).toEqual([expect.objectContaining({ style: "failure", title: "Can't open that pattern link" })]);
    expect(fake.toasts[0].message).toContain("Not a pattern name");
    expect(listProps(v.tree).searchText).toBe("");
    // Pattern rows only: chains other test files saved under tmp list here too.
    const rows = elements(v.tree).filter(
      (e) => typeName(e) === "List.Item" && String(e.props.id).startsWith("pattern:"),
    );
    expect(rows.length).toBe(patterns.length);
  });

  test("a link with no pattern at all shows a message, not a crash", async () => {
    render(Search, { launchContext: {} } as never);
    await until(() => fake.toasts.length > 0);
    expect(fake.toasts[0]).toMatchObject({
      title: "Can't open that pattern link",
      message: "The link names no pattern.",
    });
  });

  test("before the pattern list lands, a link waits: no missing toast, no selection of a row not there yet", () => {
    fake.promiseData = undefined;
    const v = render(Search, { launchContext: { pattern: "summarize" } } as never);
    expect(fake.toasts).toEqual([]);
    expect(listProps(v.tree).searchText).toBe("summarize");
    expect(listProps(v.tree).selectedItemId).toBeUndefined();
    // The list lands (any re-render reads it): now the row is selected.
    fake.promiseData = { patterns, sessions: [] };
    // (setting the same text would not re-render, so type a prefix)
    listProps(v.tree).onSearchTextChange("summ");
    expect(listProps(v.tree).selectedItemId).toBe("pattern:summarize");
  });

  test("a malformed link says so at once, without waiting for the list", () => {
    fake.promiseData = undefined;
    render(Search, { launchContext: { pattern: "../x" } } as never);
    expect(fake.toasts).toEqual([expect.objectContaining({ title: "Can't open that pattern link" })]);
  });

  test("text typed while the list loads survives a missing-name link", () => {
    fake.promiseData = undefined;
    const v = render(Search, { launchContext: { pattern: "nope_xyz" } } as never);
    fake.promiseData = { patterns, sessions: [] };
    listProps(v.tree).onSearchTextChange("sum");
    expect(fake.toasts).toEqual([expect.objectContaining({ title: "No pattern named nope_xyz" })]);
    expect(listProps(v.tree).searchText).toBe("sum");
  });

  test("once the linked row is selected, the list stops forcing it, so arrowing away sticks", () => {
    const v = render(Search, { launchContext: { pattern: "summarize" } } as never);
    const list = () => listProps(v.tree) as ReturnType<typeof listProps> & { onSelectionChange: (id: string) => void };
    expect(list().selectedItemId).toBe("pattern:summarize");
    list().onSelectionChange("pattern:summarize");
    expect(list().selectedItemId).toBeUndefined();
    list().onSelectionChange("pattern:extract_wisdom");
    expect(list().selectedItemId).toBeUndefined();
  });

  test("a second link handed to the open command wins over the first", () => {
    const v = render(Search, { launchContext: { pattern: "summarize" } } as never);
    const list = () => listProps(v.tree) as ReturnType<typeof listProps> & { onSelectionChange: (id: string) => void };
    list().onSelectionChange("pattern:summarize");
    v.setProps({ launchContext: { pattern: "extract_wisdom" } } as never);
    expect(list().searchText).toBe("extract_wisdom");
    expect(list().selectedItemId).toBe("pattern:extract_wisdom");
    // The same link again (a relist, a re-render) changes nothing and toasts nothing.
    v.setProps({ launchContext: { pattern: "extract_wisdom" } } as never);
    expect(fake.toasts).toEqual([]);
    // A bad second link toasts once and clears the first link's search.
    v.setProps({ launchContext: { pattern: "--x" } } as never);
    expect(fake.toasts.map((x) => x.title)).toEqual(["Can't open that pattern link"]);
    expect(list().searchText).toBe("");
  });
});
