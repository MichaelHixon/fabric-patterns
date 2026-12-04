// ISC-123 + ISC-130: Fabric Runs in the menu bar, always there (F30): one item per running run, then
// the 5 newest finished runs; a run opens Fabric History on it; Stop Run… asks there (ISC-37's
// confirmation), never from the menu bar; starting a background run refreshes the menu at once.
import { afterEach, beforeEach, describe, expect, setSystemTime, test } from "bun:test";
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fake, resetFake, tmp } from "./raycast-mock";
import { elements, render as mount, typeName, until } from "./render-harness";

const { Color } = await import("@raycast/api");

const FAKE = join(import.meta.dir, "fake-fabric.sh");
const { RUNS_DIR, runInBackground } = await import("../src/background");
const MenuBar = (await import("../src/menu-bar")).default;
const { shortTime } = await import("../src/deliver");
const BackgroundRuns = (await import("../src/background-runs")).default;

const mounted: { unmount: () => void }[] = [];
const render: typeof mount = (fn, props) => {
  const v = mount(fn, props);
  mounted.push(v);
  return v;
};
/** A run record as the wrapper leaves it: no exit file and a live pid means running. */
function seed(id: string, pattern: string, exit?: string, pid = process.pid) {
  const dir = join(RUNS_DIR, id);
  mkdirSync(dir, { recursive: true });
  const meta = {
    id,
    pattern,
    inputLabel: "Clipboard",
    startedAt: new Date().toISOString(),
    pid,
    finalDir: tmp,
    finalName: "x.md",
  };
  writeFileSync(join(dir, "meta.json"), JSON.stringify(meta));
  if (exit !== undefined) writeFileSync(join(dir, "exit"), exit);
}
const items = (tree: unknown) => elements(tree).filter((e) => typeName(e) === "MenuBarExtra.Item");
/** Recent's items, by key: their titles are leads or patterns, like Fabric History's rows (ISC-137.2). */
const recentItems = (tree: unknown) => items(tree).filter((e) => String(e.key ?? "").startsWith("recent-"));
/** An icon's name: icons are stub functions, which toEqual treats as all equal. */
const iconName = (i: unknown) => ((i as { source?: unknown }).source ?? i) as { displayName: string };
const item = (tree: unknown, title: string) =>
  items(tree).find((e) => e.props.title === title)!.props as { onAction: () => Promise<void> };

beforeEach(() => {
  // The fixtures are dated 2026-12-02 and 03; a fixed now keeps them inside History's 7 days (Greptile, #34323).
  setSystemTime(new Date(2026, 11, 4, 12, 0));
  resetFake();
  fake.prefs = { fabricPath: FAKE, saveFolder: tmp, defaultOutput: "clipboard" };
  rmSync(RUNS_DIR, { recursive: true, force: true });
});
afterEach(() => {
  setSystemTime();
  for (const v of mounted.splice(0)) v.unmount();
  rmSync(RUNS_DIR, { recursive: true, force: true });
});

const bar = (tree: unknown) => elements(tree).find((e) => typeName(e) === "MenuBarExtra");
const sectionTitles = (tree: unknown) =>
  elements(tree)
    .filter((e) => typeName(e) === "MenuBarExtra.Section")
    .map((e) => e.props.title as string | undefined);
/** A finished run started at `startedAt`, which is what Recent (like Fabric History) sorts by. */
function finished(id: string, pattern: string, code: string, startedAt: Date) {
  seed(id, pattern, code);
  const meta = join(RUNS_DIR, id, "meta.json");
  writeFileSync(
    meta,
    JSON.stringify({ ...JSON.parse(readFileSync(meta, "utf8")), startedAt: startedAt.toISOString() }),
  );
}

describe("ISC-132: Recent Runs Shown and Recent Runs Include", () => {
  /** `count` finished runs, one a minute; every third one ran in Raycast (kind foreground). */
  function many(count: number) {
    for (let i = 0; i < count; i++) {
      const id = `20261202-10${String(i).padStart(2, "0")}00-${String(i).padStart(6, "a")}`;
      finished(id, `p${i}`, "0", new Date(2026, 11, 2, 10, i));
      if (i % 3 === 0) {
        const meta = join(RUNS_DIR, id, "meta.json");
        writeFileSync(meta, JSON.stringify({ ...JSON.parse(readFileSync(meta, "utf8")), kind: "foreground" }));
      }
    }
  }
  // These runs have no answer, so each is titled by its pattern.
  const recentPatterns = (tree: unknown) => recentItems(tree).map((e) => String(e.props.title));

  test("with no preference set, 5 of all runs", () => {
    many(25);
    expect(recentPatterns(render(MenuBar, undefined as never).tree)).toEqual(["p24", "p23", "p22", "p21", "p20"]);
  });

  test.each([
    ["5", 5],
    ["10", 10],
    ["20", 20],
  ])("Recent Runs Shown %s lists %d", (count, n) => {
    many(25);
    fake.prefs = { ...fake.prefs, recentCount: count };
    const got = recentPatterns(render(MenuBar, undefined as never).tree);
    expect(got).toHaveLength(n);
    expect(got[0]).toBe("p24");
  });

  test("Background runs only leaves out runs watched in Raycast", () => {
    many(25);
    fake.prefs = { ...fake.prefs, recentCount: "10", recentKind: "background" };
    const got = recentPatterns(render(MenuBar, undefined as never).tree);
    expect(got).toHaveLength(10);
    // p24 and p21 ran in Raycast (every third), so they drop out.
    expect(got.slice(0, 4)).toEqual(["p23", "p22", "p20", "p19"]);
  });

  // Extension-wide, not on the command: live (2026-12-03) Raycast never passed the menu bar command its own
  // preferences, and they hid behind the command row's › where Michael couldn't find them.
  test("the manifest declares both preferences extension-wide with their defaults", () => {
    const pkg = JSON.parse(readFileSync(join(import.meta.dir, "..", "package.json"), "utf8"));
    expect(pkg.commands.find((c: { name: string }) => c.name === "menu-bar").preferences).toBeUndefined();
    const prefs = pkg.preferences;
    const byName = Object.fromEntries(prefs.map((p: { name: string }) => [p.name, p]));
    expect(byName.recentCount).toMatchObject({ title: "Menu Bar: Recent Runs Shown", type: "dropdown", default: "5" });
    expect(byName.recentCount.data.map((d: { value: string }) => d.value)).toEqual(["5", "10", "20"]);
    expect(byName.recentKind).toMatchObject({
      title: "Menu Bar: Recent Runs Include",
      type: "dropdown",
      default: "all",
    });
    expect(byName.recentKind.data.map((d: { value: string }) => d.value)).toEqual(["all", "background"]);
  });
});

describe("ISC-123 + ISC-130: what the menu bar shows", () => {
  test("idle with no runs at all, the icon is still there, with no count", () => {
    const b = bar(render(MenuBar, undefined as never).tree);
    expect(b).toBeDefined();
    expect(b!.props.title).toBeUndefined();
    // ISC-134.1: the extension's own mark, tinted to the menu bar's text colour, not a clock.
    expect(b!.props.icon).toEqual({ source: "command-icon.png", tintColor: Color.PrimaryText });
    expect(b!.props.tooltip).toBe("Fabric Runs");
    expect(items(render(MenuBar, undefined as never).tree).map((e) => e.props.title)).toEqual(["Fabric History"]);
  });

  test("a run that died without reporting back is listed as failed, never as running", () => {
    seed("20261202-090000-aaaaaa", "lost_one", undefined, 2_147_483_000);
    const v = render(MenuBar, undefined as never);
    expect(bar(v.tree)!.props.title).toBeUndefined();
    const lost = recentItems(v.tree).find((e) => e.props.title === "lost_one");
    expect(iconName(lost?.props.icon).displayName).toBe("Icon.XMarkCircle");
    expect(items(v.tree).map((e) => e.props.title)).not.toContain("Stop lost_one…");
  });

  test("a count of running runs and one item per running run", () => {
    seed("20261202-090000-aaaaaa", "summarize");
    seed("20261202-090100-bbbbbb", "extract_wisdom");
    seed("20261202-090200-cccccc", "done_one", "0");
    const v = render(MenuBar, undefined as never);
    const bar = elements(v.tree).find((e) => typeName(e) === "MenuBarExtra")!;
    expect(bar.props.title).toBe("2");
    const titles = items(v.tree).map((e) => e.props.title);
    expect(titles).toEqual(expect.arrayContaining(["summarize", "extract_wisdom", "Fabric History"]));
    // A finished run is never listed among the running ones; it shows under Recent instead.
    const running = items(v.tree).filter((e) => !String(e.key ?? "").startsWith("recent-"));
    expect(running.map((e) => e.props.title)).not.toContain("done_one");
    expect(recentItems(v.tree).map((e) => e.props.title)).toEqual(["done_one"]);
    expect(sectionTitles(v.tree)).toEqual(["Running", undefined, "Recent", undefined]);
  });

  test("Recent: the 5 newest finished runs in Fabric History's order (by start), each marked by status", () => {
    const at = (m: number) => new Date(2026, 11, 2, 9, m);
    finished("20261202-080000-aaaaaa", "oldest", "0", at(1));
    finished("20261202-080100-bbbbbb", "second_oldest", "0", at(2));
    finished("20261202-080200-cccccc", "done_one", "0", at(3));
    finished("20261202-080300-dddddd", "failed_one", "1", at(4));
    finished("20261202-080400-eeeeee", "stopped_one", "143", at(5));
    // Started first (however late it finished): the start decides, as in Fabric History.
    finished("20261202-070000-ffffff", "slow_one", "0", at(0));
    finished("20261202-080600-gggggg", "newest", "0", at(6));
    const v = render(MenuBar, undefined as never);
    const recent = recentItems(v.tree);
    expect(recent.map((e) => String(e.props.title))).toEqual([
      "newest",
      "stopped_one",
      "failed_one",
      "done_one",
      "second_oldest",
    ]);
    // The icons and colours Fabric History's rows use (ISC-137.1).
    expect(recent.map((e) => iconName(e.props.icon).displayName)).toEqual([
      "Icon.CheckCircle",
      "Icon.StopFilled",
      "Icon.XMarkCircle",
      "Icon.CheckCircle",
      "Icon.CheckCircle",
    ]);
  });

  test("two recent runs of one pattern started in one minute still get distinct titles", () => {
    const t = new Date(2026, 11, 2, 9, 30, 0);
    finished("20261202-093000-aaaaaa", "summarize", "0", t);
    finished("20261202-093001-bbbbbb", "summarize", "0", new Date(t.getTime() + 20_000));
    // No answers, so both are titled "summarize" unless numbered.
    const titles = recentItems(render(MenuBar, undefined as never).tree).map((e) => e.props.title as string);
    // No answers, so both are titled by the pattern, and numbered (ISC-138).
    expect(titles).toEqual(["summarize (1 of 2)", "summarize (2 of 2)"]);
  });
});

describe("ISC-130.1 + ISC-130.3: what Recent does, and doesn't do", () => {
  test("a recent run carries its start time in its tooltip and opens Fabric History on it", async () => {
    const started = new Date(2026, 11, 2, 9, 1);
    finished("20261202-090000-aaaaaa", "summarize", "0", started);
    const v = render(MenuBar, undefined as never);
    const r = recentItems(v.tree)[0];
    expect(r.props.title).toBe("summarize");
    expect(String(r.props.tooltip)).toContain(shortTime(started.toISOString()));
    await (r.props as { onAction: () => Promise<void> }).onAction();
    expect(fake.launched).toEqual([
      { name: "background-runs", type: "userInitiated", context: { select: "20261202-090000-aaaaaa" } },
    ]);
  });

  test("the menu source never copies, pastes, spawns fabric or starts a run", () => {
    const src = readFileSync(join(import.meta.dir, "..", "src", "menu-bar.tsx"), "utf8");
    expect(src).not.toMatch(/Clipboard|paste|spawn|runFabric|startRun|runInBackground/);
  });

  test("the minute tick reads only the records Recent shows (ISC-130.4)", async () => {
    const { recentRuns, readRun } = await import("../lib/background");
    for (let i = 0; i < 30; i++) {
      const hh = String(Math.floor(i / 10) + 10).padStart(2, "0");
      const id = `20261202-${hh}${String(i % 10).padStart(2, "0")}00-${String(i).padStart(6, "a")}`;
      finished(id, `p${i}`, "0", new Date(2026, 11, 2, Number(hh), i % 10));
    }
    const seen: string[] = [];
    const got = recentRuns(RUNS_DIR, 5, (dir, id) => (seen.push(id), readRun(dir, id)));
    expect(got.map((r) => r.pattern)).toEqual(["p29", "p28", "p27", "p26", "p25"]);
    expect(seen).toHaveLength(5);
  });

  test("rendering over old and lost records changes nothing on disk", () => {
    const old = new Date(Date.now() - 30 * 86_400_000);
    finished("20261102-090000-aaaaaa", "ancient", "0", old);
    seed("20261202-090000-bbbbbb", "lost_one", undefined, 2_147_483_000);
    writeFileSync(join(RUNS_DIR, "20261202-090000-bbbbbb", "input.txt"), "selected text");
    const before = readdirSync(RUNS_DIR, { recursive: true }).sort();
    render(MenuBar, undefined as never);
    expect(readdirSync(RUNS_DIR, { recursive: true }).sort()).toEqual(before);
  });
});

describe("ISC-123: what its items do", () => {
  test("a run opens Fabric History on that run", async () => {
    seed("20261202-090000-aaaaaa", "summarize");
    const v = render(MenuBar, undefined as never);
    await item(v.tree, "summarize").onAction();
    expect(fake.launched).toEqual([
      { name: "background-runs", type: "userInitiated", context: { select: "20261202-090000-aaaaaa" } },
    ]);
  });

  test("Stop Run… asks in Fabric History, never stops from the menu bar", async () => {
    seed("20261202-090000-aaaaaa", "summarize");
    const v = render(MenuBar, undefined as never);
    await item(v.tree, "Stop summarize…").onAction();
    expect(fake.launched).toEqual([
      {
        name: "background-runs",
        type: "userInitiated",
        context: { askStop: "20261202-090000-aaaaaa", asked: expect.any(Number) },
      },
    ]);
    expect(fake.alerts).toEqual([]);
  });

  // ISC-128: identical MenuBarExtra.Items at one level run the wrong onAction in Raycast.
  test("two runs of one pattern get distinct titles at every level", () => {
    seed("20261202-090000-aaaaaa", "summarize");
    seed("20261202-090001-bbbbbb", "summarize");
    seed("20261202-090002-cccccc", "extract_wisdom");
    const v = render(MenuBar, undefined as never);
    const titles = items(v.tree).map((e) => e.props.title as string);
    expect(new Set(titles).size).toBe(titles.length);
    expect(titles).toContain("summarize (1 of 2)");
    expect(titles).toContain("Stop summarize (2 of 2)…");
    expect(titles).toContain("extract_wisdom");
  });

  test("launchCommand refusing shows a failure toast instead of throwing", async () => {
    seed("20261202-090000-aaaaaa", "summarize");
    fake.failLaunch = true;
    const v = render(MenuBar, undefined as never);
    await item(v.tree, "Stop summarize…").onAction();
    expect(fake.toasts.at(-1)).toEqual(
      expect.objectContaining({ style: "failure", title: "Couldn't open Fabric History" }),
    );
  });

  test("asked to stop a run that has finished, Fabric History asks nothing", async () => {
    seed("20261202-090000-aaaaaa", "summarize", "0");
    render(BackgroundRuns, { launchContext: { askStop: "20261202-090000-aaaaaa" } } as never);
    await Bun.sleep(30);
    expect(fake.alerts).toEqual([]);
  });

  test("opened to stop a run, Fabric History confirms first, and a no stops nothing", async () => {
    seed("20261202-090000-aaaaaa", "summarize");
    fake.confirm = false;
    render(BackgroundRuns, { launchContext: { askStop: "20261202-090000-aaaaaa" } } as never);
    await until(() => fake.alerts.length > 0);
    expect(fake.alerts).toEqual(["Stop this run?"]);
    await Bun.sleep(50);
    // Declined: Stop never ran, so not even its "Stopping…" spinner or a refusal appears.
    expect(fake.toasts.map((t) => t.title)).toEqual([]);
  });
});

describe("ISC-123: starting a background run shows it at once", () => {
  test("runInBackground refreshes the menu bar command, and a refusal from Raycast changes nothing", async () => {
    fake.failLaunch = true;
    const ok = await runInBackground(
      FAKE,
      { pattern: "summarize", input: { kind: "text", text: "hi" } },
      "Clipboard",
      tmp,
    );
    expect(ok).toBe(true);
    expect(fake.launched).toEqual([{ name: "menu-bar", type: "background" }]);
    expect(fake.huds).toEqual(["Running summarize in the background"]);
  });
});

describe("ISC-137.2: Recent items look like their Fabric History rows", () => {
  test("titled by the lead, led by History's coloured status icon, the rest of the row in the tooltip", () => {
    const at = new Date(2026, 11, 3, 10, 38);
    finished("20261203-103800-aaaaaa", "humanize_MH", "0", at);
    const metaPath = join(RUNS_DIR, "20261203-103800-aaaaaa", "meta.json");
    writeFileSync(
      metaPath,
      JSON.stringify({
        ...JSON.parse(readFileSync(metaPath, "utf8")),
        kind: "foreground",
        inputLabel: "Selected text (Drafts)",
      }),
    );
    writeFileSync(join(RUNS_DIR, "20261203-103800-aaaaaa", "answer.md"), "He also has a second booking.");
    finished("20261203-103000-bbbbbb", "summarize", "1", new Date(2026, 11, 3, 10, 30));
    const recent = recentItems(render(MenuBar, undefined as never).tree);
    expect(recent.map((e) => e.props.title)).toEqual(["He also has a second boo…", "summarize"]);
    expect(recent.map((e) => e.props.tooltip)).toEqual([
      `Done · humanize_MH · Ran in Raycast · Selected text (Drafts) · ${shortTime(at.toISOString())}`,
      `Failed · summarize · Ran in the background · Clipboard · ${shortTime(new Date(2026, 11, 3, 10, 30).toISOString())}`,
    ]);
    expect(recent.map((e) => (e.props.icon as { tintColor: unknown }).tintColor)).toEqual([Color.Green, Color.Red]);
  });
});

describe("ISC-138: no two menu items share a title, across sections", () => {
  test("a running and a finished run of one pattern get different titles", () => {
    seed("20261203-110000-aaaaaa", "summarize");
    finished("20261203-100000-bbbbbb", "summarize", "1", new Date(2026, 11, 3, 10, 0));
    const titles = items(render(MenuBar, undefined as never).tree).map((e) => String(e.props.title));
    expect(new Set(titles).size).toBe(titles.length);
    expect(titles).toEqual(["summarize (1 of 2)", "Stop summarize (1 of 2)…", "summarize (2 of 2)", "Fabric History"]);
  });

  test("a run never takes Fabric History's title", () => {
    finished("20261203-100000-bbbbbb", "Fabric History", "1", new Date(2026, 11, 3, 10, 0));
    const titles = items(render(MenuBar, undefined as never).tree).map((e) => String(e.props.title));
    expect(titles.filter((t) => t === "Fabric History")).toHaveLength(1);
  });
});

describe("ISC-139.2: a Recent item's subtitle is its 24-hour time", () => {
  test("13:33, with the source only in the tooltip", () => {
    finished("20261203-133300-aaaaaa", "humanize_MH", "0", new Date(2026, 11, 3, 13, 33));
    const meta = join(RUNS_DIR, "20261203-133300-aaaaaa", "meta.json");
    writeFileSync(
      meta,
      JSON.stringify({ ...JSON.parse(readFileSync(meta, "utf8")), inputLabel: "Selected text (Drafts)" }),
    );
    const item = recentItems(render(MenuBar, undefined as never).tree)[0];
    expect(item.props.subtitle).toBe("13:33");
    expect(String(item.props.tooltip)).toContain("Selected text (Drafts)");
  });
});

describe("ISC-140.6: Recent never offers a run History is about to delete", () => {
  test("a finished run older than 7 days is left out of recentRuns and the menu", async () => {
    const { recentRuns } = await import("../lib/background");
    finished("20261120-090000-oldold", "expired_one", "0", new Date(2026, 10, 20, 9, 0));
    finished("20261203-090000-newnew", "fresh_one", "0", new Date(2026, 11, 3, 9, 0));
    expect(recentRuns(RUNS_DIR, 5).map((r) => r.pattern)).toEqual(["fresh_one"]);
    expect(recentItems(render(MenuBar, undefined as never).tree)).toHaveLength(1);
  });

  test("the scan stops at the first expired run instead of rereading the whole history", async () => {
    const { recentRuns, readRun } = await import("../lib/background");
    finished("20261203-090000-newnew", "fresh_one", "0", new Date(2026, 11, 3, 9, 0));
    for (let i = 0; i < 10; i++)
      finished(
        `202611${String(10 + i)}-090000-old${String(i).padStart(3, "0")}`,
        `old${i}`,
        "0",
        new Date(2026, 10, 10 + i, 9),
      );
    const seen: string[] = [];
    const got = recentRuns(RUNS_DIR, 5, (dir, id) => (seen.push(id), readRun(dir, id)));
    expect(got.map((r) => r.pattern)).toEqual(["fresh_one"]);
    expect(seen).toEqual(["20261203-090000-newnew", "20261119-090000-old009"]);
  });
});

describe("ISC-140.5: recentRuns' skip", () => {
  test("a skipped id is never read and doesn't count against n", async () => {
    const { recentRuns, readRun } = await import("../lib/background");
    seed("20261203-120000-runrun", "running_one");
    for (let i = 0; i < 6; i++)
      finished(`20261203-1${i}0000-aaaaa${i}`, `p${i}`, "0", new Date(2026, 11, 3, 10 + i, 0));
    const seen: string[] = [];
    const got = recentRuns(
      RUNS_DIR,
      5,
      (dir, id) => (seen.push(id), readRun(dir, id)),
      "all",
      new Set(["20261203-120000-runrun"]),
    );
    expect(seen).not.toContain("20261203-120000-runrun");
    expect(got).toHaveLength(5);
  });

  test("the menu lists 5 Recent items beside a running run", () => {
    seed("20261203-120000-runrun", "running_one");
    for (let i = 0; i < 6; i++)
      finished(`20261203-1${i}0000-aaaaa${i}`, `p${i}`, "0", new Date(2026, 11, 3, 10 + i, 0));
    expect(recentItems(render(MenuBar, undefined as never).tree)).toHaveLength(5);
  });
});

describe("ISC-142.1: the menu's tooltip names the model, as History's detail does", () => {
  test("Done · pattern · model · where · input · time", () => {
    finished("20261203-140000-aaaaaa", "summarize", "0", new Date(2026, 11, 3, 14, 0));
    const metaPath = join(RUNS_DIR, "20261203-140000-aaaaaa", "meta.json");
    writeFileSync(metaPath, JSON.stringify({ ...JSON.parse(readFileSync(metaPath, "utf8")), model: "Raycast AI" }));
    const tip = String(recentItems(render(MenuBar, undefined as never).tree)[0].props.tooltip);
    expect(tip.split(" · ").slice(0, 3)).toEqual(["Done", "summarize", "Raycast AI"]);
  });
});
