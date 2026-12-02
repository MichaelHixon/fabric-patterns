import { afterAll, describe, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DEFAULT_FABRIC_PATH,
  DEFAULT_SAVE_FOLDER,
  fabricPathFromPref,
  isRunnableFile,
  pastedPath,
  resolveFabricPath,
  saveFolderFromPref,
  writeNewFile,
} from "../lib/paths";

// A fake home, joined at runtime so no literal home path sits in the repo.
const HOME = join("/", "Users", "someone");
const has =
  (...paths: string[]) =>
  (p: string) =>
    paths.includes(p);

describe("pastedPath (paste-in Preferences paths)", () => {
  test.each([
    [`${HOME}/Notes`, `${HOME}/Notes`],
    [`  ${HOME}/Notes \n`, `${HOME}/Notes`],
    [`'${HOME}/My Notes'`, `${HOME}/My Notes`],
    [`"${HOME}/My Notes"`, `${HOME}/My Notes`],
    ["~/Notes", `${HOME}/Notes`],
    ["~", HOME],
    [`file://${HOME}/My%20Notes/`, `${HOME}/My Notes`],
    [`${HOME}/Notes///`, `${HOME}/Notes`],
    ["/", "/"],
    ["relative/dir", "relative/dir"],
  ])("%p → %p", (raw, want) => {
    expect(pastedPath(raw, HOME)).toBe(want);
  });

  test("empty or blank means unset", () => {
    expect(pastedPath(undefined, HOME)).toBeUndefined();
    expect(pastedPath("   ", HOME)).toBeUndefined();
    expect(pastedPath('""', HOME)).toBeUndefined();
  });

  test.each([
    [`file://localhost${HOME}/x`, `${HOME}/x`],
    ["'~/Notes'", `${HOME}/Notes`],
  ])("%p → %p", (raw, want) => {
    expect(pastedPath(raw, HOME)).toBe(want);
  });

  test("a malformed file:// URL comes back as typed, so it is refused as not absolute rather than silently unset", () => {
    const bad = "file://%E0%A4%A";
    expect(pastedPath(bad, HOME)).toBe(bad);
    expect(pastedPath(bad, HOME)!.startsWith("/")).toBe(false);
  });

  test("~user is not expanded (only the user's own home)", () => {
    expect(pastedPath("~root/x", HOME)).toBe("~root/x");
  });
});

describe("a fabric path that isn't there falls back to its -ai sibling", () => {
  test.each<[string, string, string[], string]>([
    ["configured path exists", "/x/fabric", ["/x/fabric", "/x/fabric-ai"], "/x/fabric"],
    ["fabric missing, fabric-ai there", "/x/fabric", ["/x/fabric-ai"], "/x/fabric-ai"],
    ["fabric-ai missing, fabric there", "/x/fabric-ai", ["/x/fabric"], "/x/fabric"],
    ["neither: the configured path, for the not-found state", "/x/fabric-ai", [], "/x/fabric-ai"],
    ["another name has no sibling", "/x/fabric-dev", ["/x/fabric", "/x/fabric-ai"], "/x/fabric-dev"],
    ["only the file name is swapped", "/fabric/bin/fabric", ["/fabric/bin/fabric-ai"], "/fabric/bin/fabric-ai"],
  ])("%s", (_, configured, exist, want) => {
    expect(resolveFabricPath(configured, has(...exist))).toBe(want);
  });
});

describe("Intel Macs: the default path falls back to /usr/local/bin", () => {
  test.each<[string, string[], string]>([
    ["ISC-53: only /usr/local/bin/fabric-ai", ["/usr/local/bin/fabric-ai"], "/usr/local/bin/fabric-ai"],
    ["ISC-53: only /usr/local/bin/fabric", ["/usr/local/bin/fabric"], "/usr/local/bin/fabric"],
    [
      "fabric-ai wins over fabric there too",
      ["/usr/local/bin/fabric", "/usr/local/bin/fabric-ai"],
      "/usr/local/bin/fabric-ai",
    ],
    [
      "Homebrew's sibling beats /usr/local",
      ["/opt/homebrew/bin/fabric", "/usr/local/bin/fabric-ai"],
      "/opt/homebrew/bin/fabric",
    ],
    ["nowhere: the default, for the not-found state", [], DEFAULT_FABRIC_PATH],
  ])("%s", (_, exist, want) => {
    expect(resolveFabricPath(DEFAULT_FABRIC_PATH, has(...exist), "x64")).toBe(want);
  });

  test("ISC-53.1: a path the user typed is never swapped for a /usr/local binary", () => {
    const all = has("/usr/local/bin/fabric-ai", "/usr/local/bin/fabric");
    expect(resolveFabricPath(`${HOME}/bin/fabric`, all, "x64")).toBe(`${HOME}/bin/fabric`);
    expect(resolveFabricPath("/opt/homebrew/bin/fabric", all, "x64")).toBe("/opt/homebrew/bin/fabric");
  });

  test("ISC-53.2: when the default path exists, /usr/local is never consulted", () => {
    const asked: string[] = [];
    const got = resolveFabricPath(
      DEFAULT_FABRIC_PATH,
      (p) => {
        asked.push(p);
        return p === DEFAULT_FABRIC_PATH;
      },
      "x64",
    );
    expect(got).toBe(DEFAULT_FABRIC_PATH);
    expect(asked).toEqual([DEFAULT_FABRIC_PATH]);
  });

  // A blank field shows the default as its placeholder (ISC-116), so it must behave as the default.
  test.each([[""], ["   "], [undefined]])("ISC-116.1: a blank Fabric Path (%p) resolves like the default", (raw) => {
    expect(fabricPathFromPref(raw, HOME, has(DEFAULT_FABRIC_PATH))).toBe(DEFAULT_FABRIC_PATH);
    expect(fabricPathFromPref(raw, HOME, has("/usr/local/bin/fabric-ai"), "x64")).toBe("/usr/local/bin/fabric-ai");
    expect(fabricPathFromPref(raw, HOME, has(), "arm64")).toBe(DEFAULT_FABRIC_PATH);
  });

  test("ISC-116.1: a typed Fabric Path is pasted-path cleaned, then resolved", () => {
    expect(fabricPathFromPref(" '~/bin/fabric' ", HOME, has(`${HOME}/bin/fabric`))).toBe(`${HOME}/bin/fabric`);
  });

  test("ISC-53.4: Apple Silicon never consults /usr/local, even with the default missing", () => {
    const asked: string[] = [];
    const got = resolveFabricPath(
      DEFAULT_FABRIC_PATH,
      (p) => {
        asked.push(p);
        return p.startsWith("/usr/local/");
      },
      "arm64",
    );
    expect(got).toBe(DEFAULT_FABRIC_PATH);
    expect(asked.filter((p) => p.startsWith("/usr/local/"))).toEqual([]);
  });
});

// A blank Save Folder shows ~/Documents/Fabric as its placeholder (ISC-116), so it saves there.
describe("ISC-116.2: a blank Save Folder means ~/Documents/Fabric", () => {
  test.each([[""], ["   "], [undefined]])("%p resolves to the default under the home folder", (raw) => {
    expect(saveFolderFromPref(raw, HOME)).toBe(`${HOME}/Documents/Fabric`);
    expect(saveFolderFromPref(raw, HOME)).toBe(pastedPath(DEFAULT_SAVE_FOLDER, HOME)!); // tied to the constant
  });

  test("a typed Save Folder is pasted-path cleaned and wins over the default", () => {
    expect(saveFolderFromPref(" '~/Notes/' ", HOME)).toBe(`${HOME}/Notes`);
  });

  test("a save to the blank default creates the folder, as a set folder's save does", () => {
    const home = realpathSync(mkdtempSync(join(tmpdir(), "fabric-home-")));
    try {
      const folder = saveFolderFromPref("", home);
      expect(existsSync(folder)).toBe(false);
      const path = writeNewFile(folder, "a.md", "hi", join(home, ".config", "fabric", "patterns"));
      expect(path).toBe(join(home, "Documents", "Fabric", "a.md"));
      expect(readFileSync(path, "utf8")).toBe("hi");
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});

describe("ISC-53.5: only a regular, executable file counts as fabric", () => {
  const dir = mkdtempSync(join(tmpdir(), "fabric-runnable-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const file = (name: string, mode: number) => {
    const p = join(dir, name);
    writeFileSync(p, "#!/bin/sh\n");
    chmodSync(p, mode);
    return p;
  };

  test("an executable file is runnable", () => {
    expect(isRunnableFile(file("exec", 0o755))).toBe(true);
  });

  test("a plain data file, a directory and a missing path are not", () => {
    expect(isRunnableFile(file("data", 0o644))).toBe(false);
    expect(isRunnableFile(dir)).toBe(false);
    expect(isRunnableFile(join(dir, "absent"))).toBe(false);
  });

  test("a symlink to an executable file is runnable (Homebrew links its binaries)", () => {
    const link = join(dir, "link");
    symlinkSync(file("target", 0o755), link);
    expect(isRunnableFile(link)).toBe(true);
  });
});
