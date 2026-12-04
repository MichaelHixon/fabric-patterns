// ISC-124: drafts for Edit Pattern's system.md and user.md. Typing is kept in LocalStorage; reopening
// shows the saved file and offers Restore Draft, never restoring by itself; a draft is kept on a failed
// save and when the file changed, and cleared only after a successful save (a pending write too).
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fake, resetFake, tmp } from "./raycast-mock";
import { elements, render as mount, settle, typeName } from "./render-harness";
import { action, field, submit, titles } from "./view-helpers";

const FAKE = join(import.meta.dir, "fake-fabric.sh");
const { EditPattern } = await import("../src/edit-pattern");
const { DRAFT_MAX_BYTES } = await import("../src/use-draft");

const mounted: { unmount: () => void }[] = [];
const render: typeof mount = (fn, props) => {
  const v = mount(fn, props);
  mounted.push(v);
  return v;
};
const KEY = "draft.pattern.zz-draft";
const stored = () =>
  fake.kv.has(KEY) ? (JSON.parse(fake.kv.get(KEY)!) as { values: Record<string, string>; savedAt: string }) : undefined;
const restoreTitle = (tree: unknown) => titles(tree).find((t) => t.startsWith("Restore Draft"));
let dir = "";

beforeEach(() => {
  resetFake();
  fake.kv.clear();
  dir = join(tmp, `drafts-${Math.random().toString(36).slice(2)}`);
  mkdirSync(join(dir, "zz-draft"), { recursive: true });
  writeFileSync(join(dir, "zz-draft", "system.md"), "Saved system.\n");
  fake.prefs = { fabricPath: FAKE, saveFolder: tmp, defaultOutput: "clipboard", customPatternsFolder: dir };
});
afterEach(() => {
  for (const v of mounted.splice(0)) v.unmount();
});

describe("ISC-124: the stored draft is read through useLocalStorage (Raycast's data-hooks rule)", () => {
  test("opening Edit Pattern reads its draft key with the hook", async () => {
    render(EditPattern, { name: "zz-draft" } as never);
    await settle();
    expect(fake.localStorageReads).toEqual([KEY]);
  });
});

describe("ISC-124: typing is kept", () => {
  test("an edit is written as a draft after a pause", async () => {
    const v = render(EditPattern, { name: "zz-draft" });
    field(v.tree, "system").onChange("Edited system.");
    await Bun.sleep(650);
    expect(stored()?.values).toEqual({ system: "Edited system.", user: "" });
  });

  test("closing the form mid-pause still keeps what was typed", async () => {
    const v = render(EditPattern, { name: "zz-draft" });
    field(v.tree, "system").onChange("Typed then closed.");
    v.unmount();
    await Bun.sleep(20);
    expect(stored()?.values.system).toBe("Typed then closed.");
  });

  test("an edit that grows past the cap drops the smaller one still waiting to be written", async () => {
    const v = render(EditPattern, { name: "zz-draft" });
    field(v.tree, "system").onChange("Small edit.");
    field(v.tree, "system").onChange("é".repeat(DRAFT_MAX_BYTES / 2 + 1));
    await Bun.sleep(650);
    expect(stored()).toBeUndefined();
  });

  test("an edit undone within the pause leaves no draft", async () => {
    const v = render(EditPattern, { name: "zz-draft" });
    field(v.tree, "system").onChange("Briefly different.");
    field(v.tree, "system").onChange("Saved system.\n");
    await Bun.sleep(650);
    expect(stored()).toBeUndefined();
  });

  test("opening and leaving untouched writes nothing", async () => {
    render(EditPattern, { name: "zz-draft" });
    await Bun.sleep(650);
    expect(stored()).toBeUndefined();
  });

  test("a draft over the size cap is not written", async () => {
    const v = render(EditPattern, { name: "zz-draft" });
    field(v.tree, "system").onChange("x".repeat(DRAFT_MAX_BYTES + 1));
    await Bun.sleep(650);
    expect(stored()).toBeUndefined();
  });
});

describe("ISC-124: reopening offers the draft, never forces it", () => {
  const seedDraft = (savedAt = new Date().toISOString()) =>
    fake.kv.set(KEY, JSON.stringify({ values: { system: "Draft system.", user: "Draft user." }, savedAt }));

  test("the saved file shows, with Restore Draft offered and a line saying a draft exists", async () => {
    seedDraft();
    const v = render(EditPattern, { name: "zz-draft" });
    await settle(10);
    expect(field(v.tree, "system").value).toBe("Saved system.\n");
    expect(restoreTitle(v.tree)).toMatch(/^Restore Draft from /);
    expect(
      elements(v.tree).some((e) => typeName(e) === "Form.Description" && /unsaved draft/i.test(String(e.props.text))),
    ).toBe(true);
  });

  test("Restore Draft fills both fields", async () => {
    seedDraft();
    const v = render(EditPattern, { name: "zz-draft" });
    await settle(10);
    action(v.tree, restoreTitle(v.tree)!).onAction();
    expect([field(v.tree, "system").value, field(v.tree, "user").value]).toEqual(["Draft system.", "Draft user."]);
  });

  test("a draft older than 7 days is dropped, not offered", async () => {
    seedDraft(new Date(Date.now() - 8 * 86_400_000).toISOString());
    const v = render(EditPattern, { name: "zz-draft" });
    await settle(10);
    expect(restoreTitle(v.tree)).toBeUndefined();
    expect(stored()).toBeUndefined();
  });

  test("a draft is kept when the saved file changed since it was taken", async () => {
    seedDraft();
    writeFileSync(join(dir, "zz-draft", "system.md"), "Changed elsewhere.\n");
    const v = render(EditPattern, { name: "zz-draft" });
    await settle(10);
    expect(field(v.tree, "system").value).toBe("Changed elsewhere.\n");
    expect(restoreTitle(v.tree)).toBeDefined();
    expect(stored()?.values.system).toBe("Draft system.");
  });
});

describe("ISC-124: a draft ends only with a successful save", () => {
  test("Save clears the draft, and a write still pending never brings it back", async () => {
    const v = render(EditPattern, { name: "zz-draft" });
    field(v.tree, "system").onChange("Edited system.");
    await submit(v.tree).onSubmit();
    await Bun.sleep(650);
    expect(stored()).toBeUndefined();
  });

  test("a failed save keeps the draft", async () => {
    mkdirSync(join(dir, "zz-taken"));
    const v = render(EditPattern, { name: "zz-draft" });
    field(v.tree, "system").onChange("Edited system.");
    field(v.tree, "name").onChange("zz-taken");
    await submit(v.tree).onSubmit();
    await Bun.sleep(650);
    expect(stored()?.values.system).toBe("Edited system.");
  });
});
