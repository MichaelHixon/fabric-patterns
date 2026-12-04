// ISC-126: Raycast AI chat tools, optional. list-patterns reads; run-pattern always confirms (pattern,
// model, length, preview), validates again when it runs, sends chat text as literal stdin, refuses a
// model changed since the confirmation, runs one at a time and caps its time and output.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fake, resetFake, tmp } from "./raycast-mock";
import { loggedArgv } from "./view-helpers";

const FAKE = join(import.meta.dir, "fake-fabric.sh");
const listPatterns = (await import("../src/tools/list-patterns")).default;
const runTool = await import("../src/tools/run-pattern");
const runPattern = runTool.default;
const { confirmation, MAX_TOOL_INPUT, MAX_TOOL_OUTPUT, toolLimits } = runTool;
const { RAYCAST_AI } = await import("../lib/models");

const saved = { ...process.env };
let log = "";
const setPins = (p: Record<string, unknown>) => fake.kv.set("models.v1", JSON.stringify({ pins: p }));

beforeEach(() => {
  resetFake();
  fake.kv.clear();
  fake.prefs = { fabricPath: FAKE, saveFolder: tmp, defaultOutput: "clipboard" };
  log = join(tmp, `log-${Math.random().toString(36).slice(2)}`);
  process.env.FAKE_FABRIC_LOG = log;
});
afterEach(() => {
  for (const k of ["FAKE_FABRIC_LOG", "FAKE_FABRIC_SLEEP", "FAKE_FABRIC_CHUNKS", "FAKE_FABRIC_EXIT"])
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
});

describe("ISC-126: list-patterns", () => {
  test("names and one-line descriptions, narrowed by an optional query", async () => {
    const all = await listPatterns({});
    expect(all.length).toBeGreaterThan(1);
    expect(all.every((p) => typeof p.name === "string")).toBe(true);
    const some = await listPatterns({ query: "summar" });
    expect(some.length).toBeGreaterThan(0);
    expect(some.every((p) => `${p.name} ${p.description ?? ""}`.toLowerCase().includes("summar"))).toBe(true);
  });
});

describe("ISC-126: run-pattern's confirmation", () => {
  test("names the pattern, the model (fabric default when none is pinned), the length and a preview", async () => {
    const c = await confirmation({ pattern: "summarize", input: "x".repeat(400) });
    const info = Object.fromEntries((c?.info ?? []).map((i) => [i.name, i.value]));
    expect(info).toEqual({
      Pattern: "summarize",
      Model: "fabric default",
      Input: "400 characters",
      Preview: `${"x".repeat(300)}…`,
      Sends: "This text to the model above, which uses its tokens",
    });
  });

  test("a pinned model is named with its vendor", async () => {
    setPins({ summarize: { vendor: "Anthropic", model: "claude-haiku-4-5" } });
    const c = await confirmation({ pattern: "summarize", input: "hi" });
    expect(c?.info?.find((i) => i.name === "Model")?.value).toBe("claude-haiku-4-5 (Anthropic)");
  });
});

describe("ISC-126: run-pattern runs only what was confirmed", () => {
  test("chat text goes to fabric as literal stdin, a URL included, and the answer comes back", async () => {
    await confirmation({ pattern: "summarize", input: "https://example.com/page" });
    const out = await runPattern({ pattern: "summarize", input: "https://example.com/page" });
    expect(out).toBe("chunk 1\nchunk 2\nchunk 3\n");
    const logged = readFileSync(log, "utf8");
    const argv = loggedArgv(logged);
    expect(argv).toContain("--pattern=summarize");
    expect(argv.filter((a) => /^--(scrape_url|youtube|attachment)/.test(a))).toEqual([]);
    expect(logged).toContain("https://example.com/page");
  });

  test.each([
    ["a path", "../evil"],
    ["a flag", "--config=x"],
  ])("refuses %s before fabric is even asked", async (_what, pattern) => {
    await confirmation({ pattern, input: "hi" });
    await expect(runPattern({ pattern, input: "hi" })).rejects.toThrow(/isn't a pattern name/);
    expect(existsSync(log)).toBe(false);
  });

  test("refuses a name fabric doesn't list", async () => {
    await confirmation({ pattern: "zz_not_a_pattern", input: "hi" });
    await expect(runPattern({ pattern: "zz_not_a_pattern", input: "hi" })).rejects.toThrow(/no pattern named/);
  });

  test("refuses input over the cap, and empty input", async () => {
    const big = "x".repeat(MAX_TOOL_INPUT + 1);
    await confirmation({ pattern: "summarize", input: big });
    await expect(runPattern({ pattern: "summarize", input: big })).rejects.toThrow(/Run Fabric Pattern/);
    await confirmation({ pattern: "summarize", input: "  " });
    await expect(runPattern({ pattern: "summarize", input: "  " })).rejects.toThrow(/no text/);
  });

  test("refuses when the model changed after the confirmation", async () => {
    await confirmation({ pattern: "summarize", input: "hi" });
    setPins({ summarize: { vendor: "Anthropic", model: "claude-haiku-4-5" } });
    await expect(runPattern({ pattern: "summarize", input: "hi" })).rejects.toThrow(/model changed/i);
  });

  test("with no confirmation recorded here (Raycast's own gate, or Always Allow), it still runs", async () => {
    expect(await runPattern({ pattern: "summarize", input: "no record" })).toContain("chunk 1");
  });

  test("a confirmation's model check is used once, then dropped", async () => {
    await confirmation({ pattern: "summarize", input: "once" });
    await runPattern({ pattern: "summarize", input: "once" });
    setPins({ summarize: { vendor: "Anthropic", model: "claude-haiku-4-5" } });
    // The record was used by the first run, so this one is not judged against the old model.
    expect(await runPattern({ pattern: "summarize", input: "once" })).toContain("chunk 1");
  });

  test("a pattern pinned to Raycast AI runs on Raycast AI", async () => {
    fake.access.add("AI");
    process.env.FAKE_FABRIC_DRYRUN_FILE = join(import.meta.dir, "fixtures", "dryrun-plain.txt");
    setPins({ summarize: RAYCAST_AI });
    await confirmation({ pattern: "summarize", input: "hi" });
    const out = await runPattern({ pattern: "summarize", input: "hi" });
    delete process.env.FAKE_FABRIC_DRYRUN_FILE;
    expect(out).toBe("Raycast answer.");
    expect(fake.asked.length).toBe(1);
  });

  test("a run past the time limit is stopped, and the next run isn't blocked", async () => {
    const was = toolLimits.timeoutMs;
    toolLimits.timeoutMs = 100;
    process.env.FAKE_FABRIC_SLEEP = "2";
    try {
      await confirmation({ pattern: "summarize", input: "slow" });
      await expect(runPattern({ pattern: "summarize", input: "slow" })).rejects.toThrow(/longer than/);
    } finally {
      toolLimits.timeoutMs = was;
      delete process.env.FAKE_FABRIC_SLEEP;
    }
    await confirmation({ pattern: "summarize", input: "next" });
    expect(await runPattern({ pattern: "summarize", input: "next" })).toContain("chunk 1");
  });

  test("one run at a time", async () => {
    process.env.FAKE_FABRIC_SLEEP = "0.5";
    await confirmation({ pattern: "summarize", input: "a" });
    await confirmation({ pattern: "summarize", input: "b" });
    const first = runPattern({ pattern: "summarize", input: "a" });
    await expect(runPattern({ pattern: "summarize", input: "b" })).rejects.toThrow(/already running/i);
    await first;
  });

  test("a long answer is cut at the cap and says so", async () => {
    process.env.FAKE_FABRIC_CHUNKS = String(Math.ceil(MAX_TOOL_OUTPUT / 8) + 10);
    await confirmation({ pattern: "summarize", input: "hi" });
    const out = await runPattern({ pattern: "summarize", input: "hi" });
    expect(out.length).toBeLessThan(MAX_TOOL_OUTPUT + 200);
    expect(out).toMatch(/cut at/i);
  });

  test("a failed run is an error carrying fabric's message, not an answer", async () => {
    process.env.FAKE_FABRIC_EXIT = "1";
    process.env.FAKE_FABRIC_STDERR = "fabric says no";
    await confirmation({ pattern: "summarize", input: "hi" });
    await expect(runPattern({ pattern: "summarize", input: "hi" })).rejects.toThrow("fabric says no");
    delete process.env.FAKE_FABRIC_STDERR;
  });
});

describe("ISC-126.1: without Raycast AI nothing changes", () => {
  test("no command imports the tools", () => {
    const src = join(import.meta.dir, "..", "src");
    const files = readdirSync(src).filter((f) => /\.tsx?$/.test(f));
    const importers = files.filter((f) => /from "\.\/tools\//.test(readFileSync(join(src, f), "utf8")));
    expect(importers).toEqual([]);
  });

  test("the manifest declares both tools and tells Raycast AI to list before running", () => {
    const pkg = JSON.parse(readFileSync(join(import.meta.dir, "..", "package.json"), "utf8")) as {
      tools?: { name: string }[];
      ai?: { instructions?: string };
    };
    expect((pkg.tools ?? []).map((t) => t.name).sort()).toEqual(["list-patterns", "run-pattern"]);
    expect(pkg.ai?.instructions).toMatch(/list-patterns/);
  });
});

describe("ISC-141.2: AI Chat runs follow the Default Model", () => {
  test("ISC-141.6: a text too long for Raycast AI takes fabric's default, in the confirmation (Greptile, #34323)", async () => {
    fake.access.add("AI");
    fake.prefs = { ...fake.prefs, defaultModel: "raycast-ai" };
    const c = await confirmation({ pattern: "summarize", input: "x".repeat(190_000) });
    expect(c?.info?.find((i) => i.name === "Model")?.value).toBe("fabric default");
  });

  test("the confirmation names Raycast AI when it is the default and nothing is pinned", async () => {
    fake.access.add("AI");
    fake.prefs = { ...fake.prefs, defaultModel: "raycast-ai" };
    const c = await confirmation({ pattern: "summarize", input: "hello" });
    const info = Object.fromEntries((c?.info ?? []).map((i) => [i.name, i.value]));
    expect(String(info.Model)).toMatch(/Raycast AI/);
  });
});
