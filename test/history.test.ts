// F31: Fabric History holds every run. A run that finishes in the Result view leaves the same record a
// background run does (ISC-131), History shows its answer (ISC-131.2), and the command is renamed
// Fabric History without changing its internal name (ISC-131.1).
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { FAKE_ANTHROPIC_KEY } from "./fake-secrets";
import { fake, resetFake, tmp } from "./raycast-mock";
import { elements, render as mount, typeName, until } from "./render-harness";
import { label } from "./view-helpers";

const FAKE = join(import.meta.dir, "fake-fabric.sh");
const { Action } = await import("@raycast/api");
const { RUNS_DIR } = await import("../src/background");
const { recordFinished, readRun, STOPPED_CODE, deleteRun, clearFinished } = await import("../lib/background");
const { ResultView } = await import("../src/result");
const History = (await import("../src/background-runs")).default;
const { keepListNumbers, modelUsed, answerLead, answerPath, dayHeading, ranWhere, runKeywords, timeOnly } =
  await import("../lib/history");

const mounted: { unmount: () => void }[] = [];
const render: typeof mount = (fn, props) => {
  const v = mount(fn, props);
  mounted.push(v);
  return v;
};
const records = () => (existsSync(RUNS_DIR) ? readdirSync(RUNS_DIR) : []);
const saved = { ...process.env };

beforeEach(() => {
  resetFake();
  fake.prefs = { fabricPath: FAKE, saveFolder: tmp, defaultOutput: "clipboard" };
  rmSync(RUNS_DIR, { recursive: true, force: true });
});
afterEach(() => {
  for (const v of mounted.splice(0)) v.unmount();
  rmSync(RUNS_DIR, { recursive: true, force: true });
  for (const k of ["FAKE_FABRIC_EXIT", "FAKE_FABRIC_STDERR", "FAKE_FABRIC_SLEEP"])
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
});

describe("ISC-131: recordFinished writes a background-shaped record", () => {
  const base = { pattern: "summarize", inputLabel: "Clipboard", startedAt: new Date(2026, 11, 3, 9, 0) };

  test("a done run: status done, kind foreground, the answer in answer.md, stderr redacted, no input", () => {
    const id = recordFinished(RUNS_DIR, {
      ...base,
      result: { code: 0, stdout: "The answer.", stderr: `note ${FAKE_ANTHROPIC_KEY}`, aborted: false },
    });
    const r = readRun(RUNS_DIR, id)!;
    expect([r.status, r.kind, r.pattern, r.inputLabel, r.lost]).toEqual([
      "done",
      "foreground",
      "summarize",
      "Clipboard",
      false,
    ]);
    expect(readFileSync(join(RUNS_DIR, id, "answer.md"), "utf8")).toBe("The answer.");
    // On disk, not through readRun (which redacts again on read): the key must never be written.
    expect(readFileSync(join(RUNS_DIR, id, "stderr"), "utf8")).not.toContain(FAKE_ANTHROPIC_KEY);
    expect(readFileSync(join(RUNS_DIR, id, "stderr"), "utf8")).toContain("note ");
    expect(readdirSync(join(RUNS_DIR, id)).sort()).toEqual(["answer.md", "exit", "meta.json", "stderr"]);
  });

  test("a stopped run reads stopped; a failed one failed", () => {
    const stopped = recordFinished(RUNS_DIR, {
      ...base,
      result: { code: null, stdout: "part", stderr: "", aborted: true },
    });
    const failed = recordFinished(RUNS_DIR, {
      ...base,
      result: { code: 2, stdout: "", stderr: "boom", aborted: false },
    });
    expect(readFileSync(join(RUNS_DIR, stopped, "exit"), "utf8")).toBe(String(STOPPED_CODE));
    expect([readRun(RUNS_DIR, stopped)!.status, readRun(RUNS_DIR, failed)!.status]).toEqual(["stopped", "failed"]);
    // Only a finished run keeps an answer: the stopped run's partial "part" is not written (ISC-140.1).
    expect(existsSync(join(RUNS_DIR, stopped, "answer.md"))).toBe(false);
    expect(existsSync(join(RUNS_DIR, failed, "answer.md"))).toBe(false);
  });
});

describe("ISC-131: the Result view records the run when it finishes", () => {
  const props = {
    fabricPath: FAKE,
    spec: { pattern: "summarize", input: { kind: "text" as const, text: "my selected text" } },
    inputLabel: "Selected text (TextEdit)",
    output: "clipboard" as const,
  };

  test("a finished run is recorded once, with its answer and never its input", async () => {
    const v = render(ResultView, props);
    await until(() => label(v.tree, "Delivered"));
    await until(() => records().length > 0);
    await Bun.sleep(200);
    expect(records()).toHaveLength(1);
    const r = readRun(RUNS_DIR, records()[0])!;
    expect([r.status, r.kind, r.pattern, r.inputLabel]).toEqual([
      "done",
      "foreground",
      "summarize",
      "Selected text (TextEdit)",
    ]);
    expect(readFileSync(join(RUNS_DIR, r.id, "answer.md"), "utf8")).toBe("chunk 1\nchunk 2\nchunk 3\n");
    const all = readdirSync(join(RUNS_DIR, r.id)).map((f) => readFileSync(join(RUNS_DIR, r.id, f), "utf8"));
    expect(all.join("\n")).not.toContain("my selected text");
  });

  test("a failed run is recorded as failed", async () => {
    process.env.FAKE_FABRIC_EXIT = "1";
    process.env.FAKE_FABRIC_STDERR = "fake failure";
    render(ResultView, props);
    await until(() => records().length > 0);
    expect(readRun(RUNS_DIR, records()[0])!.status).toBe("failed");
  });

  test("a preview is never recorded", async () => {
    const v = render(ResultView, { ...props, spec: { ...props.spec, dryRun: true } });
    await until(() => (v.tree ? elements(v.tree).length > 0 : false));
    await Bun.sleep(300);
    expect(records()).toEqual([]);
  });

  test("a run unmounted before it finishes is not recorded", async () => {
    process.env.FAKE_FABRIC_SLEEP = "2";
    const v = render(ResultView, props);
    await Bun.sleep(100);
    v.unmount();
    await Bun.sleep(300);
    expect(records()).toEqual([]);
  });
});

describe("ISC-131.2 + ISC-131.1: Fabric History shows every run", () => {
  test("a foreground run's answer shows from its answer.md, with where it ran", async () => {
    recordFinished(RUNS_DIR, {
      pattern: "summarize",
      inputLabel: "Clipboard",
      startedAt: new Date(),
      result: { code: 0, stdout: "Foreground answer.", stderr: "", aborted: false },
    });
    const v = render(History, {} as never);
    await until(() => elements(v.tree).some((e) => typeName(e) === "List.Item"));
    const md = elements(v.tree)
      .filter((e) => typeName(e) === "List.Item.Detail")
      .map((e) => e.props.markdown as string)
      .join("\n");
    expect(md).toContain("Foreground answer.");
    expect(label(v.tree, "Ran")).toBe("In Raycast");
  });

  test("the list is named for history, not background runs", async () => {
    const v = render(History, {} as never);
    await until(() => elements(v.tree).some((e) => typeName(e) === "List"));
    const list = elements(v.tree).find((e) => typeName(e) === "List")!;
    expect(list.props.searchBarPlaceholder).toBe("Search Fabric History…");
    const empty = elements(v.tree).find((e) => typeName(e) === "List.EmptyView")!;
    expect(empty.props.title).toBe("No runs yet");
  });

  test("ISC-133: the search-bar filter shows all, background-only or Raycast-only runs, remembered", async () => {
    const at = (m: number) => new Date(2026, 11, 3, 9, m);
    const fg = recordFinished(RUNS_DIR, {
      pattern: "watched",
      inputLabel: "Clipboard",
      startedAt: at(2),
      result: { code: 0, stdout: "a", stderr: "", aborted: false },
    });
    const bgDir = join(RUNS_DIR, "20261203-090100-bbbbbb");
    mkdirSync(bgDir, { recursive: true });
    writeFileSync(join(bgDir, "exit"), "0");
    writeFileSync(
      join(bgDir, "meta.json"),
      JSON.stringify({
        id: "20261203-090100-bbbbbb",
        pattern: "backgrounded",
        inputLabel: "YouTube video",
        startedAt: at(1).toISOString(),
        finalDir: tmp,
        finalName: "x.md",
      }),
    );
    const v = render(History, {} as never);
    await until(() => elements(v.tree).filter((e) => typeName(e) === "List.Item").length === 2);
    const list = () => elements(v.tree).find((e) => typeName(e) === "List")!;
    const dropdown = list().props.searchBarAccessory as {
      props: { storeValue?: boolean; onChange: (v: string) => void; children: unknown };
    };
    expect(dropdown.props.storeValue).toBe(true);
    const values = elements(dropdown)
      .filter((e) => typeName(e) === "List.Dropdown.Item")
      .map((e) => [e.props.title, e.props.value]);
    expect(values).toEqual([
      ["All Runs", "all"],
      ["In the Background", "background"],
      ["In Raycast", "foreground"],
    ]);
    // Rows are titled by their answer's lead, so tell them apart by pattern, the first keyword (ISC-136.2).
    const shown = () =>
      elements(v.tree)
        .filter((e) => typeName(e) === "List.Item")
        .map((e) => (e.props.keywords as string[])[0]);
    dropdown.props.onChange("background");
    await until(() => shown().length === 1);
    expect(shown()).toEqual(["backgrounded"]);
    dropdown.props.onChange("foreground");
    await until(() => shown()[0] === "watched");
    expect(shown()).toEqual(["watched"]);
    expect(
      elements(v.tree)
        .filter((e) => typeName(e) === "List.Item")
        .map((e) => e.props.id),
    ).toEqual([fg]);
  });

  test("ISC-133.1: a run opened from the menu is listed whatever the filter; an empty filter says so", async () => {
    const id = recordFinished(RUNS_DIR, {
      pattern: "watched",
      inputLabel: "Clipboard",
      startedAt: new Date(),
      result: { code: 0, stdout: "a", stderr: "", aborted: false },
    });
    const v = render(History, { launchContext: { select: id } } as never);
    await until(() => elements(v.tree).some((e) => typeName(e) === "List.Item"));
    const dropdown = elements(v.tree).find((e) => typeName(e) === "List")!.props.searchBarAccessory as {
      props: { onChange: (v: string) => void };
    };
    dropdown.props.onChange("background");
    await Bun.sleep(50);
    expect(
      elements(v.tree)
        .filter((e) => typeName(e) === "List.Item")
        .map((e) => e.props.id),
    ).toEqual([id]);
    // Without a run to keep, the background filter leaves nothing and the empty view names it.
    const w = render(History, {} as never);
    await until(() => elements(w.tree).some((e) => typeName(e) === "List.Item"));
    (
      elements(w.tree).find((e) => typeName(e) === "List")!.props.searchBarAccessory as {
        props: { onChange: (v: string) => void };
      }
    ).props.onChange("background");
    await until(() => !elements(w.tree).some((e) => typeName(e) === "List.Item"));
    expect(elements(w.tree).find((e) => typeName(e) === "List.EmptyView")!.props.title).toBe(
      "No runs in the background",
    );
  });

  test("the manifest title is Fabric History; the command name is unchanged", () => {
    const pkg = JSON.parse(readFileSync(join(import.meta.dir, "..", "package.json"), "utf8"));
    const cmd = pkg.commands.find((c: { name: string }) => c.name === "background-runs");
    expect(cmd?.title).toBe("Fabric History");
  });
});

describe("ISC-134.2: Delete Run and Clear History", () => {
  const done = (pattern: string, m: number) =>
    recordFinished(RUNS_DIR, {
      pattern,
      inputLabel: "Clipboard",
      startedAt: new Date(2026, 11, 3, 9, m),
      result: { code: 0, stdout: "answer", stderr: "", aborted: false },
    });
  /** A record with no exit file and a live pid: running. */
  function running(id: string) {
    const dir = join(RUNS_DIR, id);
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, "meta.json"),
      JSON.stringify({
        id,
        pattern: "live",
        inputLabel: "YouTube video",
        startedAt: new Date().toISOString(),
        pid: process.pid,
        finalDir: tmp,
        finalName: "x.md",
      }),
    );
  }

  test("deleteRun removes a finished run and refuses a running one", () => {
    const a = done("one", 1);
    running("20261203-095000-runrun");
    expect(deleteRun(RUNS_DIR, a)).toBe(true);
    expect(existsSync(join(RUNS_DIR, a))).toBe(false);
    expect(deleteRun(RUNS_DIR, "20261203-095000-runrun")).toBe(false);
    expect(existsSync(join(RUNS_DIR, "20261203-095000-runrun"))).toBe(true);
    // Never a path outside the runs folder.
    expect(deleteRun(RUNS_DIR, "../elsewhere")).toBe(false);
  });

  test("clearFinished removes every finished run and keeps running ones", () => {
    done("one", 1);
    done("two", 2);
    running("20261203-095000-runrun");
    expect(clearFinished(RUNS_DIR)).toBe(2);
    expect(records()).toEqual(["20261203-095000-runrun"]);
  });

  const actionOn = (tree: unknown, title: string) =>
    elements(tree).find((e) => typeName(e).startsWith("Action") && e.props.title === title)?.props as
      { onAction: () => Promise<void>; style?: unknown } | undefined;

  test("Delete Run is destructive and confirms; a no deletes nothing, a yes deletes the run", async () => {
    const id = done("one", 1);
    const v = render(History, {} as never);
    await until(() => !!actionOn(v.tree, "Delete Run"));
    expect(actionOn(v.tree, "Delete Run")!.style).toBe(Action.Style.Destructive);
    fake.confirm = false;
    await actionOn(v.tree, "Delete Run")!.onAction();
    expect(fake.alerts).toEqual(["Delete this run?"]);
    expect(existsSync(join(RUNS_DIR, id))).toBe(true);
    fake.confirm = true;
    await actionOn(v.tree, "Delete Run")!.onAction();
    expect(existsSync(join(RUNS_DIR, id))).toBe(false);
  });

  test("Clear History confirms, then removes finished runs only", async () => {
    done("one", 1);
    done("two", 2);
    running("20261203-095000-runrun");
    const v = render(History, {} as never);
    await until(() => !!actionOn(v.tree, "Clear History"));
    expect(actionOn(v.tree, "Clear History")!.style).toBe(Action.Style.Destructive);
    // A no clears nothing (ISC-140.5).
    fake.confirm = false;
    await actionOn(v.tree, "Clear History")!.onAction();
    expect(records()).toHaveLength(3);
    fake.confirm = true;
    fake.alerts.length = 0;
    await actionOn(v.tree, "Clear History")!.onAction();
    expect(fake.alerts).toEqual(["Clear Fabric History?"]);
    expect(records()).toEqual(["20261203-095000-runrun"]);
  });
});

describe("ISC-135: Fabric History rows say more", () => {
  const now = new Date(2026, 11, 3, 15, 0);

  test("day headings: Today, Yesterday, then the date", () => {
    expect(dayHeading(new Date(2026, 11, 3, 0, 5).toISOString(), now)).toBe("Today");
    expect(dayHeading(new Date(2026, 11, 2, 23, 59).toISOString(), now)).toBe("Yesterday");
    expect(dayHeading(new Date(2026, 11, 1, 9, 0).toISOString(), now)).toMatch(/Dec/);
  });

  test("keywords: input label words, where it ran, and the answer's start", () => {
    const k = runKeywords(
      { inputLabel: "YouTube video · Clipboard", kind: "foreground" } as never,
      "Elephants never forget. " + "x".repeat(400),
    );
    expect(k).toEqual(expect.arrayContaining(["YouTube", "video", "Clipboard", "Raycast", "Elephants"]));
    expect(k.join(" ").length).toBeLessThan(420);
    expect(runKeywords({ inputLabel: "Clipboard" } as never, undefined)).toEqual(
      expect.arrayContaining(["background"]),
    );
  });

  test("rows sit under day headings, carry both icons with tooltips, and leave the time to the detail", async () => {
    recordFinished(RUNS_DIR, {
      pattern: "summarize",
      inputLabel: "YouTube video · Clipboard",
      startedAt: new Date(),
      result: { code: 0, stdout: "Elephants never forget.", stderr: "", aborted: false },
    });
    const v = render(History, {} as never);
    await until(() => elements(v.tree).some((e) => typeName(e) === "List.Item"));
    const sections = elements(v.tree)
      .filter((e) => typeName(e) === "List.Section")
      .map((e) => e.props.title);
    expect(sections).toEqual(["Today"]);
    const row = elements(v.tree).find((e) => typeName(e) === "List.Item")!;
    const acc = row.props.accessories as { icon?: unknown; tooltip?: string; text?: string }[];
    const name = (i: unknown) => (i as { displayName: string }).displayName;
    // ISC-139: the row's only accessory is its 24-hour start time; input and where it ran are in the detail.
    expect(acc.map((a) => (a.icon ? name(a.icon) : a.text))).toEqual([expect.stringMatching(/^\d{2}:\d{2}$/)]);
    const meta = elements(row.props.detail).filter((e) => typeName(e) === "List.Item.Detail.Metadata.Label");
    expect(meta.map((e) => e.props.title)).toEqual(expect.arrayContaining(["Started"]));
    expect(row.props.keywords).toEqual(expect.arrayContaining(["Elephants", "Raycast", "YouTube"]));
  });
});

describe("ISC-136 + ISC-136.2: a run's lead, its answer's first words", () => {
  test("ISC-139.1: prose: the first 24 characters, trailing space trimmed, with … when more follow", () => {
    expect(answerLead("He also has a second booking on his account.")).toBe("He also has a second boo…");
    expect(answerLead("Andres booked his stays twice.")).toBe("Andres booked his stays…");
    expect(answerLead("Exactly twenty-four char")).toBe("Exactly twenty-four char");
    expect(answerLead("Short one")).toBe("Short one");
  });

  test("headings and capital label lines are skipped; list, quote and emphasis markers stripped", () => {
    expect(answerLead("# ONE SENTENCE SUMMARY:\n\nProcrastinators have an instant monkey.")).toBe(
      "Procrastinators have an…",
    );
    expect(answerLead("IDEAS:\n- **Teaching** a skill is the fastest way.")).toBe("Teaching a skill is the…");
    expect(answerLead("**SUMMARY:**\n> 1. Quoted point here now")).toBe("Quoted point here now");
  });

  test("no answer, or nothing but headings, has no lead", () => {
    expect(answerLead(undefined)).toBeUndefined();
    expect(answerLead("")).toBeUndefined();
    expect(answerLead("# TITLE\n\nIDEAS:\n")).toBeUndefined();
  });

  test("where it ran, and where its answer was kept", () => {
    expect(ranWhere({ kind: "foreground" })).toBe("Ran in Raycast");
    expect(ranWhere({})).toBe("Ran in the background");
  });

  test("ISC-136.4: the saved file while it exists, else the run's own copy, else nothing", () => {
    const runs = join(tmp, "ap-runs");
    const saved = join(tmp, "ap-saved.md");
    rmSync(runs, { recursive: true, force: true });
    mkdirSync(join(runs, "a"), { recursive: true });
    expect(answerPath(runs, { id: "a", output: saved })).toBeUndefined();
    writeFileSync(join(runs, "a", "answer.md"), "own");
    // The saved file was moved or deleted: the record's own copy still answers.
    expect(answerPath(runs, { id: "a", output: saved })).toBe(join(runs, "a", "answer.md"));
    writeFileSync(saved, "saved");
    expect(answerPath(runs, { id: "a", output: saved })).toBe(saved);
    expect(answerPath(runs, { id: "a" })).toBe(join(runs, "a", "answer.md"));
    rmSync(runs, { recursive: true, force: true });
    rmSync(saved, { force: true });
  });

  test("a History row is titled by its lead, the pattern is in its detail, and search still finds it by pattern", async () => {
    recordFinished(RUNS_DIR, {
      pattern: "summarize",
      inputLabel: "Clipboard",
      startedAt: new Date(),
      result: {
        code: 0,
        stdout: "# ONE SENTENCE SUMMARY:\nElephants never forget a face.",
        stderr: "",
        aborted: false,
      },
    });
    const v = render(History, {} as never);
    await until(() => elements(v.tree).some((e) => typeName(e) === "List.Item"));
    const row = elements(v.tree).find((e) => typeName(e) === "List.Item")!;
    expect(row.props.title).toBe("Elephants never forget a…");
    expect(row.props.subtitle).toBeUndefined();
    const meta = elements(row.props.detail).filter((e) => typeName(e) === "List.Item.Detail.Metadata.Label");
    expect(meta.map((e) => [e.props.title, e.props.text])).toEqual(expect.arrayContaining([["Pattern", "summarize"]]));
    expect(row.props.keywords).toEqual(expect.arrayContaining(["summarize"]));
  });

  test("a run with no lead is titled by its pattern", async () => {
    recordFinished(RUNS_DIR, {
      pattern: "summarize",
      inputLabel: "Clipboard",
      startedAt: new Date(),
      result: { code: 1, stdout: "", stderr: "boom", aborted: false },
    });
    const v = render(History, {} as never);
    await until(() => elements(v.tree).some((e) => typeName(e) === "List.Item"));
    const row = elements(v.tree).find((e) => typeName(e) === "List.Item")!;
    expect(row.props.title).toBe("summarize");
    expect(row.props.subtitle).toBeUndefined();
  });
});

describe("ISC-138.2 + ISC-138.5: History's Stop requests and matching leads", () => {
  test("a Stop request arriving at an open History asks, once per request", async () => {
    const dir = join(RUNS_DIR, "20261203-120000-aaaaaa");
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, "meta.json"),
      JSON.stringify({
        id: "20261203-120000-aaaaaa",
        pattern: "summarize",
        inputLabel: "Clipboard",
        startedAt: new Date().toISOString(),
        pid: process.pid,
        finalDir: tmp,
        finalName: "x.md",
      }),
    );
    fake.confirm = false;
    const v = render(History, {} as never);
    await until(() => elements(v.tree).some((e) => typeName(e) === "List.Item"));
    expect(fake.alerts).toHaveLength(0);
    v.setProps({ launchContext: { askStop: "20261203-120000-aaaaaa" } } as never);
    await until(() => fake.alerts.length > 0);
    v.setProps({ launchContext: { askStop: "20261203-120000-aaaaaa" } } as never);
    await new Promise((r) => setTimeout(r, 50));
    expect(fake.alerts).toHaveLength(1);
  });

  test("ISC-138.4: the empty view promises the runs that finish, not every run", async () => {
    const v = render(History, {} as never);
    await until(() => elements(v.tree).some((e) => typeName(e) === "List.EmptyView"));
    const empty = elements(v.tree).find((e) => typeName(e) === "List.EmptyView")!;
    expect(String(empty.props.description)).toMatch(/^Each run that finishes/);
  });
});

describe("ISC-139: a row's time is 24-hour", () => {
  test("timeOnly pads and never says AM or PM", () => {
    expect(timeOnly(new Date(2026, 11, 3, 13, 33).toISOString())).toBe("13:33");
    expect(timeOnly(new Date(2026, 11, 3, 9, 7).toISOString())).toBe("09:07");
    expect(timeOnly(new Date(2026, 11, 3, 0, 5).toISOString())).toBe("00:05");
  });

  test("ISC-139.4: the detail's and tooltip's date and time is 24-hour too", async () => {
    const { shortTime } = await import("../src/deliver");
    const afternoon = shortTime(new Date(2026, 11, 3, 13, 33).toISOString());
    const midnight = shortTime(new Date(2026, 11, 3, 0, 5).toISOString());
    expect(afternoon).toContain("13:33");
    expect(midnight).toContain("00:05");
    expect(`${afternoon} ${midnight}`).not.toMatch(/AM|PM/i);
  });
});

describe("ISC-140: Yesterday across a daylight-saving change", () => {
  test("the day before is Yesterday, whether that day had 23, 24 or 25 hours", () => {
    // A zone with DST, whatever the machine runs in; Bun applies a TZ change at once.
    const saved = process.env.TZ;
    process.env.TZ = "America/New_York";
    try {
      for (const [y, mo, d] of [
        [2026, 2, 9],
        [2026, 10, 2],
        [2026, 11, 3],
      ] as const) {
        const now = new Date(y, mo, d, 12, 0);
        expect(dayHeading(new Date(y, mo, d - 1, 9, 0).toISOString(), now)).toBe("Yesterday");
        expect(dayHeading(new Date(y, mo, d - 2, 9, 0).toISOString(), now)).not.toBe("Yesterday");
      }
    } finally {
      if (saved === undefined) delete process.env.TZ;
      else process.env.TZ = saved;
    }
  });
});

describe("ISC-140.1 + ISC-140.5: answers in History", () => {
  test("two finished runs each show their own answer (the cache is per run)", async () => {
    for (const [m, text] of [
      [1, "Alpha one."],
      [2, "Beta two."],
    ] as const)
      recordFinished(RUNS_DIR, {
        pattern: "summarize",
        inputLabel: "Clipboard",
        startedAt: new Date(new Date().setHours(9, m, 0, 0)),
        result: { code: 0, stdout: text, stderr: "", aborted: false },
      });
    const v = render(History, {} as never);
    await until(() => elements(v.tree).filter((e) => typeName(e) === "List.Item").length === 2);
    const rows = elements(v.tree).filter((e) => typeName(e) === "List.Item");
    expect(rows.map((r) => r.props.title)).toEqual(["Beta two.", "Alpha one."]);
    expect(rows.map((r) => (r.props.detail as { props: { markdown: string } }).props.markdown)).toEqual([
      "Beta two.",
      "Alpha one.",
    ]);
  });

  test("a finished run with no answer says so; it isn't called gone", async () => {
    recordFinished(RUNS_DIR, {
      pattern: "summarize",
      inputLabel: "Clipboard",
      startedAt: new Date(),
      result: { code: 0, stdout: "", stderr: "", aborted: false },
    });
    const v = render(History, {} as never);
    await until(() => elements(v.tree).some((e) => typeName(e) === "List.Item"));
    const row = elements(v.tree).find((e) => typeName(e) === "List.Item")!;
    expect((row.props.detail as { props: { markdown: string } }).props.markdown).toBe("_This run gave no answer._");
  });
});

describe("ISC-140.2: each Stop from the menu asks once", () => {
  test("a second Stop of the same run after a no asks again; a repeat of one request doesn't", async () => {
    const dir = join(RUNS_DIR, "20261203-130000-aaaaaa");
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, "meta.json"),
      JSON.stringify({
        id: "20261203-130000-aaaaaa",
        pattern: "summarize",
        inputLabel: "Clipboard",
        startedAt: new Date().toISOString(),
        pid: process.pid,
        finalDir: tmp,
        finalName: "x.md",
      }),
    );
    fake.confirm = false;
    const v = render(History, {} as never);
    await until(() => elements(v.tree).some((e) => typeName(e) === "List.Item"));
    v.setProps({ launchContext: { askStop: "20261203-130000-aaaaaa", asked: 1 } } as never);
    await until(() => fake.alerts.length === 1);
    v.setProps({ launchContext: { askStop: "20261203-130000-aaaaaa", asked: 1 } } as never);
    await Bun.sleep(50);
    expect(fake.alerts).toHaveLength(1);
    v.setProps({ launchContext: { askStop: "20261203-130000-aaaaaa", asked: 2 } } as never);
    await until(() => fake.alerts.length === 2);
    expect(fake.alerts).toHaveLength(2);
  });
});

describe("ISC-142.1: History shows the model each run used", () => {
  test("modelUsed names the model as History shows it", () => {
    expect(modelUsed({})).toBe("fabric's default");
    expect(modelUsed({ model: "Raycast AI", vendor: "Raycast AI" })).toBe("Raycast AI");
    expect(modelUsed({ model: "claude-haiku-4-5", vendor: "Anthropic" })).toBe("claude-haiku-4-5 (Anthropic)");
    expect(modelUsed({ profile: { path: "/c.yaml", model: "gpt-x", vendor: "OpenAI" } })).toBe("gpt-x (OpenAI)");
    expect(modelUsed({ model: "llama3" })).toBe("llama3");
  });

  test("ISC-142.7: a chain whose steps pin models names each step's, as the Result does", () => {
    const steps = [
      { pattern: "summarize", model: "s1", vendor: "Ollama" },
      { pattern: "extract_wisdom", model: "s2" },
    ];
    expect(modelUsed({ workflow: { path: "/w.yaml", steps } as never })).toBe(
      "summarize: s1 (Ollama) · extract_wisdom: s2",
    );
    const same = [
      { pattern: "a", model: "m", vendor: "V" },
      { pattern: "b", model: "m", vendor: "V" },
    ];
    expect(modelUsed({ workflow: { path: "/w.yaml", steps: same } as never })).toBe("m (V)");
  });

  test("a recorded model shows as the detail's Model row", async () => {
    recordFinished(RUNS_DIR, {
      pattern: "summarize",
      inputLabel: "Clipboard",
      model: "Raycast AI",
      startedAt: new Date(),
      result: { code: 0, stdout: "An answer.", stderr: "", aborted: false },
    });
    const v = render(History, {} as never);
    await until(() => elements(v.tree).some((e) => typeName(e) === "List.Item"));
    const row = elements(v.tree).find((e) => typeName(e) === "List.Item")!;
    const meta = elements(row.props.detail).filter((e) => typeName(e) === "List.Item.Detail.Metadata.Label");
    expect(meta.map((e) => [e.props.title, e.props.text])).toEqual(expect.arrayContaining([["Model", "Raycast AI"]]));
  });

  test("a run finished in the Result view records its model", async () => {
    const { recordForegroundRun } = await import("../src/background");
    recordForegroundRun(
      { pattern: "summarize", input: { kind: "text", text: "x" }, model: "Raycast AI", vendor: "Raycast AI" },
      "Clipboard",
      new Date(),
      { code: 0, stdout: "Answer.", stderr: "", aborted: false } as never,
    );
    expect(readRun(RUNS_DIR, records()[0])!.model).toBe("Raycast AI");
  });
});

describe("ISC-142.6: numbered lists keep their own numbers on screen", () => {
  test("a countdown or a skipping list is escaped; a 1, 2, 3 list is left a list", () => {
    expect(keepListNumbers("# 5 Levels\n\n5. a\n\n4. b\n\n3. c")).toBe("# 5 Levels\n\n5\\. a\n\n4\\. b\n\n3\\. c");
    // Escaped lines are plain text, so each gets its own paragraph rather than running into the one above.
    expect(keepListNumbers("1. a\n3. b")).toBe("1\\. a\n\n3\\. b");
    expect(keepListNumbers("1. a\n2. b\n3. c")).toBe("1. a\n2. b\n3. c");
    expect(keepListNumbers("1. a\n   more\n2. b")).toBe("1. a\n   more\n2. b");
    expect(keepListNumbers("No list here. 2024. Done.")).toBe("No list here. 2024. Done.");
  });

  test("ISC-142.9: each indent is its own list; a nested list in order is left alone", () => {
    const nested = "1. Setup\n   1. Install\n   2. Configure\n2. Run";
    expect(keepListNumbers(nested)).toBe(nested);
    expect(keepListNumbers("1. a\n   3. x\n   1. y\n2. b")).toBe("1. a\n\n   3\\. x\n\n   1\\. y\n2. b");
  });

  test("ISC-142.9: numbered lines inside code fences are never touched", () => {
    const fenced = "```\n3. not a list\n1. still code\n```\n~~~\n5. x\n~~~";
    expect(keepListNumbers(fenced)).toBe(fenced);
    expect(keepListNumbers("```\n5. code\n```\n5. a\n4. b")).toBe("```\n5. code\n```\n\n5\\. a\n\n4\\. b");
  });

  test("ISC-142.11: a fence closes only on a bare run of its own character at least as long (CommonMark)", () => {
    const longer = "````md\n```\n5. inside\n4. inside\n```\n````";
    expect(keepListNumbers(longer)).toBe(longer);
    const info = "```\n```md\n5. x\n4. y\n```\n```";
    expect(keepListNumbers(info)).toBe(info);
    expect(keepListNumbers("~~~\n```\n5. x\n~~~\n5. a\n4. b")).toBe("~~~\n```\n5. x\n~~~\n\n5\\. a\n\n4\\. b");
  });

  test("ISC-142.11: deeper lines under an escaped item come in under four columns, never becoming code", () => {
    expect(keepListNumbers("5. Top\n    2. b\n    1. a\n4. Next")).toBe("5\\. Top\n\n   2\\. b\n\n   1\\. a\n\n4\\. Next");
    expect(keepListNumbers("5. Top\n    1. a\n    2. b\n4. Next")).toBe("5\\. Top\n   1. a\n   2. b\n\n4\\. Next");
    expect(keepListNumbers("5. Top\n  more of five\n4. Next")).toBe("5\\. Top\n  more of five\n\n4\\. Next");
  });

  test("ISC-142.13: code under an escaped item keeps its nesting (Greptile, #34323)", () => {
    const md = "5. Code:\n   ```py\n   if True:\n       print(1)\n   ```\n4. Next";
    expect(keepListNumbers(md)).toBe("5\\. Code:\n   ```py\n   if True:\n       print(1)\n   ```\n\n4\\. Next");
    expect(keepListNumbers("5. Top\n    - a\n        - b\n4. Next")).toBe("5\\. Top\n   - a\n       - b\n\n4\\. Next");
  });

  test("ISC-142.11: a lone line numbered past 1 after prose is a wrapped sentence, left alone", () => {
    const wrapped = "The best year was\n2024. Then things changed.";
    expect(keepListNumbers(wrapped)).toBe(wrapped);
    expect(keepListNumbers("Countdown:\n5. Big\n4. Smaller")).toBe("Countdown:\n\n5\\. Big\n\n4\\. Smaller");
    expect(keepListNumbers("Intro\n\n3. alone")).toBe("Intro\n\n3\\. alone");
  });

  test("History's detail shows a countdown as written; the saved answer is untouched", async () => {
    const id = recordFinished(RUNS_DIR, {
      pattern: "create_5_sentence_summary",
      inputLabel: "Clipboard",
      startedAt: new Date(),
      result: { code: 0, stdout: "5. Big\n\n4. Smaller", stderr: "", aborted: false },
    });
    const v = render(History, {} as never);
    await until(() => elements(v.tree).some((e) => typeName(e) === "List.Item"));
    const row = elements(v.tree).find((e) => typeName(e) === "List.Item")!;
    expect((row.props.detail as { props: { markdown: string } }).props.markdown).toBe("5\\. Big\n\n4\\. Smaller");
    expect(readFileSync(join(RUNS_DIR, id, "answer.md"), "utf8")).toBe("5. Big\n\n4. Smaller");
  });
});
