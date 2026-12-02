// ISC-121: the model list (`fabric -L`, about a second because it asks every vendor) is cached. Each
// screen that shows models gets the last list at once and fabric's fresh answer after; a failed load
// keeps the last list; the cache key carries the Fabric Path. Driven through the shared mock's
// useCachedPromise, which follows the real hook's contract (utils 2.3.2).
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { fake, resetFake, tmp } from "./raycast-mock";
import { elements, render as mount, typeName, until } from "./render-harness";
import { dropdown, lists } from "./view-helpers";

const FAKE = join(import.meta.dir, "fake-fabric.sh");
const { default: Browse } = await import("../src/browse");
const { ConfigureRun } = await import("../src/configure");
const { PinModel } = await import("../src/pin-model");
const { EditProfile } = await import("../src/editors");

const mounted: { unmount: () => void }[] = [];
const render: typeof mount = (fn, props) => {
  const v = mount(fn, props);
  mounted.push(v);
  return v;
};
// The cached call is loadModelRows itself, whose source asks fabric for --listmodels.
const modelCalls = () => fake.cachedCalls.filter((c) => c.fn.includes("--listmodels"));
const rowCount = (tree: unknown) => elements(tree).filter((e) => typeName(e) === "List.Item").length;
const savedExit = process.env.FAKE_FABRIC_EXIT;

beforeEach(() => {
  resetFake();
  fake.prefs = { fabricPath: FAKE, saveFolder: tmp, defaultOutput: "clipboard" };
});
afterEach(() => {
  for (const v of mounted.splice(0)) v.unmount();
  if (savedExit === undefined) delete process.env.FAKE_FABRIC_EXIT;
  else process.env.FAKE_FABRIC_EXIT = savedExit;
});

describe("ISC-121: every screen that shows models reads them through the cache, keyed by the Fabric Path", () => {
  test("Configure Run", () => {
    fake.promiseData = { strategies: [], contexts: [], transcribeModels: [] };
    render(ConfigureRun, {
      pattern: "summarize",
      resolved: { source: "clipboard", text: "hi" },
      onRun: () => {},
    } as never);
    expect(modelCalls().map((c) => c.args)).toEqual([[FAKE]]);
  });

  test("Pin Model", () => {
    render(PinModel, { pattern: "summarize" } as never);
    expect(modelCalls().map((c) => c.args)).toEqual([[FAKE]]);
  });

  test("New Config", () => {
    render(EditProfile, {} as never);
    expect(modelCalls().map((c) => c.args)).toEqual([[FAKE]]);
  });

  test("Manage Fabric loads nothing on open and loads once Models is chosen", () => {
    fake.promiseData = lists();
    const v = render(Browse, undefined as never);
    expect(modelCalls().every((c) => !c.execute)).toBe(true);
    dropdown(v.tree).onChange("model");
    expect(modelCalls().at(-1)).toEqual(expect.objectContaining({ args: [FAKE], execute: true }));
  });
});

describe("ISC-121: the last list shows at once, and a failed load keeps it", () => {
  test("opened a second time, Pin Model lists the models before fabric answers again", async () => {
    const first = render(PinModel, { pattern: "summarize" } as never);
    await until(() => rowCount(first.tree) > 0);
    const n = rowCount(first.tree);
    first.unmount();
    const second = render(PinModel, { pattern: "summarize" } as never);
    expect(rowCount(second.tree)).toBe(n);
  });

  test("when fabric fails, the list it gave last time stays", async () => {
    const first = render(PinModel, { pattern: "summarize" } as never);
    await until(() => rowCount(first.tree) > 0);
    const n = rowCount(first.tree);
    first.unmount();
    process.env.FAKE_FABRIC_EXIT = "1";
    const second = render(PinModel, { pattern: "summarize" } as never);
    // Settled, not merely started: the rejection has landed before the rows are read.
    await until(() => fake.cacheSettled.includes("rejected"));
    expect(rowCount(second.tree)).toBe(n);
  });
});
