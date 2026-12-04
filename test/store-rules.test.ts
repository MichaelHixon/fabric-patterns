// ISC-129: the machine-checkable rules Raycast's review bot holds every Store PR to
// (raycast/extensions .greptile/config.json: failure-toasts, launch-command-try-catch, ai-tools-evals),
// so a Store update can't reach review with one of them broken.
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "..");
const sources = ["src", "src/tools", "lib"].flatMap((d) =>
  readdirSync(join(ROOT, d))
    .filter((f) => /\.tsx?$/.test(f))
    .map((f) => ({ file: `${d}/${f}`, text: readFileSync(join(ROOT, d, f), "utf8") })),
);

/** The body of every `catch (…) { … }` block, braces balanced. */
function catchBodies(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/catch\s*(\([^)]*\))?\s*\{/g)) {
    let depth = 1;
    let i = m.index! + m[0].length;
    const start = i;
    while (i < text.length && depth) {
      if (text[i] === "{") depth++;
      else if (text[i] === "}") depth--;
      i++;
    }
    out.push(text.slice(start, i - 1));
  }
  return out;
}

/** Every `launchCommand(` call that is neither inside a try block nor followed by `.catch(`. */
function uncaughtLaunches(text: string): number {
  let n = 0;
  for (const m of text.matchAll(/launchCommand\(/g)) {
    const before = text.slice(0, m.index);
    if (/import[^;]*$/.test(before.slice(before.lastIndexOf(";") + 1))) continue;
    // The call's closing paren, then whether `.catch(` follows it.
    let depth = 1;
    let i = m.index! + m[0].length;
    while (i < text.length && depth) {
      if (text[i] === "(") depth++;
      else if (text[i] === ")") depth--;
      i++;
    }
    if (/^\s*\.catch\(/.test(text.slice(i))) continue;
    const tryAt = before.lastIndexOf("try {");
    const tryOpen = tryAt >= 0 && catchBodies(text.slice(tryAt)).length > 0 && !before.slice(tryAt).includes("} catch");
    if (!tryOpen) n++;
  }
  return n;
}

describe("Store review rules (ISC-129)", () => {
  test("the scans see the source: files, catch blocks and launchCommand calls exist", () => {
    expect(sources.length).toBeGreaterThan(20);
    expect(sources.flatMap((s) => catchBodies(s.text)).length).toBeGreaterThan(10);
    expect(sources.filter((s) => s.text.includes("launchCommand(")).length).toBeGreaterThanOrEqual(2);
  });

  test("no catch block builds a Failure toast by hand (showFailureToast instead)", () => {
    const hits = sources.flatMap((s) =>
      catchBodies(s.text)
        .filter((b) => /showToast\(\{[^}]*Toast\.Style\.Failure/.test(b))
        .map(() => s.file),
    );
    expect(hits).toEqual([]);
  });

  test("the hand-built-toast scan fires on a planted one (positive control)", () => {
    const planted = `try { x(); } catch (e) { showToast({ style: Toast.Style.Failure, title: "no" }); }`;
    expect(catchBodies(planted).some((b) => /showToast\(\{[^}]*Toast\.Style\.Failure/.test(b))).toBe(true);
  });

  test("every launchCommand is caught", () => {
    expect(sources.filter((s) => uncaughtLaunches(s.text) > 0).map((s) => s.file)).toEqual([]);
  });

  test("the launchCommand scan fires on an uncaught one and passes caught ones (controls)", () => {
    expect(uncaughtLaunches(`const f = () => launchCommand({ name: "a" });`)).toBe(1);
    expect(uncaughtLaunches(`void launchCommand({ name: "a" }).catch(() => undefined);`)).toBe(0);
    expect(
      uncaughtLaunches(`async function f() { try { await launchCommand({ name: "a" }); } catch (e) { g(e); } }`),
    ).toBe(0);
  });

  test("ai.evals exercise both tools, run-pattern with the user's text unchanged", () => {
    const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
    const evals: { input: string; expected: unknown[] }[] = pkg.ai?.evals ?? [];
    expect(evals.length).toBeGreaterThan(0);
    for (const e of evals) expect(e.input.startsWith(`@${pkg.name} `)).toBe(true);
    const calls = JSON.stringify(evals.map((e) => e.expected));
    for (const t of pkg.tools.map((x: { name: string }) => x.name)) expect(calls).toContain(`"${t}"`);
    const run = evals
      .flatMap((e) => e.expected.map((x) => ({ input: e.input, x })))
      .find(({ x }) => (x as { callsTool?: { name?: string } }).callsTool?.name === "run-pattern");
    const text = (run!.x as { callsTool: { arguments: { input: string } } }).callsTool.arguments.input;
    expect(run!.input.endsWith(text)).toBe(true);
  });
});
