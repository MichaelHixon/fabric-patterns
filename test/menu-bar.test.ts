// ISC-123: Fabric Runs in the menu bar. Shown only while a background run is running, one item per
// running run; a run opens Show Background Runs on it; Stop Run… asks there (ISC-37's confirmation),
// never from the menu bar; starting a background run refreshes the menu at once.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fake, resetFake, tmp } from "./raycast-mock";
import { elements, render as mount, typeName, until } from "./render-harness";

const FAKE = join(import.meta.dir, "fake-fabric.sh");
const { RUNS_DIR, runInBackground } = await import("../src/background");
const MenuBar = (await import("../src/menu-bar")).default;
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
const item = (tree: unknown, title: string) =>
  items(tree).find((e) => e.props.title === title)!.props as { onAction: () => Promise<void> };

beforeEach(() => {
  resetFake();
  fake.prefs = { fabricPath: FAKE, saveFolder: tmp, defaultOutput: "clipboard" };
  rmSync(RUNS_DIR, { recursive: true, force: true });
});
afterEach(() => {
  for (const v of mounted.splice(0)) v.unmount();
  rmSync(RUNS_DIR, { recursive: true, force: true });
});

describe("ISC-123: what the menu bar shows", () => {
  test("nothing at all while no run is running, finished runs included", () => {
    seed("20261202-090000-aaaaaa", "summarize", "0");
    expect(render(MenuBar, undefined as never).tree).toBeNull();
  });

  test("a run that died without reporting back is not shown as running", () => {
    seed("20261202-090000-aaaaaa", "lost_one", undefined, 2_147_483_000);
    expect(render(MenuBar, undefined as never).tree).toBeNull();
  });

  test("a count of running runs and one item per running run", () => {
    seed("20261202-090000-aaaaaa", "summarize");
    seed("20261202-090100-bbbbbb", "extract_wisdom");
    seed("20261202-090200-cccccc", "done_one", "0");
    const v = render(MenuBar, undefined as never);
    const bar = elements(v.tree).find((e) => typeName(e) === "MenuBarExtra")!;
    expect(bar.props.title).toBe("2");
    const titles = items(v.tree).map((e) => e.props.title);
    expect(titles).toEqual(expect.arrayContaining(["summarize", "extract_wisdom", "Show Background Runs"]));
    expect(titles).not.toContain("done_one");
  });
});

describe("ISC-123: what its items do", () => {
  test("a run opens Show Background Runs on that run", async () => {
    seed("20261202-090000-aaaaaa", "summarize");
    const v = render(MenuBar, undefined as never);
    await item(v.tree, "summarize").onAction();
    expect(fake.launched).toEqual([
      { name: "background-runs", type: "userInitiated", context: { select: "20261202-090000-aaaaaa" } },
    ]);
  });

  test("Stop Run… asks in Show Background Runs, never stops from the menu bar", async () => {
    seed("20261202-090000-aaaaaa", "summarize");
    const v = render(MenuBar, undefined as never);
    await item(v.tree, "Stop summarize…").onAction();
    expect(fake.launched).toEqual([
      { name: "background-runs", type: "userInitiated", context: { askStop: "20261202-090000-aaaaaa" } },
    ]);
    expect(fake.alerts).toEqual([]);
  });

  test("asked to stop a run that has finished, Show Background Runs asks nothing", async () => {
    seed("20261202-090000-aaaaaa", "summarize", "0");
    render(BackgroundRuns, { launchContext: { askStop: "20261202-090000-aaaaaa" } } as never);
    await Bun.sleep(30);
    expect(fake.alerts).toEqual([]);
  });

  test("opened to stop a run, Show Background Runs confirms first, and a no stops nothing", async () => {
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
