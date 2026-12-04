// The one stand-in for @raycast/api and @raycast/utils. bun test runs every file in one process
// and module mocks are process-wide, so two files mocking @raycast/api with different shapes
// break whichever loads second ("Export named 'Action' not found"). Every test that needs
// Raycast imports this module and drives the shared `fake` state.
import { mock } from "bun:test";
import { copyFileSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ReactElement } from "react";
import { hooks, stub } from "./render-harness";

/** A toast as showToast received it; the one shape every test reads. */
type Toasted = {
  style?: string;
  title?: string;
  message?: string;
  primaryAction?: { title: string; onAction?: (t: unknown) => void };
};

export const tmp = realpathSync(mkdtempSync(join(tmpdir(), "fabric-raycast-")));
process.on("exit", () => rmSync(tmp, { recursive: true, force: true }));
// environment.assetsPath is tmp: the real background wrapper sits there, as it does in the built extension.
copyFileSync(join(import.meta.dir, "..", "assets", "fabric-bg.sh"), join(tmp, "fabric-bg.sh"));

/** Every knob's starting value; resetFake restores exactly this, so a new knob can't leak between tests. */
const initial = () => ({
  prefs: {} as Record<string, string | undefined>,
  failWrites: false,
  selected: "",
  clipboard: undefined as string | undefined,
  copied: [] as string[],
  /** What Clipboard.paste was handed. */
  pasted: [] as string[],
  /** The options each Clipboard.paste call was handed, in order. */
  pasteOptions: [] as unknown[],
  /** How many times closeMainWindow ran. */
  windowCloses: 0,
  failCopy: false,
  toasts: [] as Toasted[],
  /** Each toast as showToast received it, before any setter ran. */
  shown: [] as Toasted[],
  /** Toasts whose hide() ran. */
  hidden: [] as Toasted[],
  /** How many times openExtensionPreferences ran. */
  prefsOpened: 0,
  /** What showHUD was handed. */
  huds: [] as string[],
  nav: { pushed: [] as ReactElement[], pops: 0 },
  /** What @raycast/utils usePromise hands back as `data`. */
  promiseData: undefined as unknown,
  /** When set, revalidate() hands it over as `data` a tick later, the order a real re-list lands in. */
  relist: undefined as unknown,
  /** Finder is the app in front, with these files selected. */
  finderFront: false,
  finderPaths: [] as string[],
  /** Each confirmAlert title, in order. */
  alerts: [] as string[],
  /** What confirmAlert answers. */
  confirm: true,
  /** LocalStorage.getItem rejects. */
  failReads: false,
  /** Each key useLocalStorage read, in order. */
  localStorageReads: [] as string[],
  /** Which gated APIs environment.canAccess grants, by name ("BrowserExtension", "AI"); none by default. */
  access: new Set<string>(),
  /** What BrowserExtension.getTabs answers; a string makes it reject with that message. */
  tabs: [] as { id: number; url: string; title?: string; active: boolean }[] | string,
  /** BrowserExtension.getContent's answer per tab id; a missing id rejects. */
  tabContent: new Map<number, string>(),
  /** Each AI.ask call: the prompt and its options (creativity; whether a signal came with it). */
  asked: [] as { prompt: string; creativity?: unknown; signal: boolean }[],
  /** What AI.ask streams, chunk by chunk. */
  aiChunks: ["Raycast ", "answer."] as string[],
  /** AI.ask streams nothing and waits until its signal aborts (a Stop mid-answer). */
  aiHold: false,
  /** An aborted AI.ask resolves with what it had instead of rejecting (the API leaves this open). */
  aiAbortResolves: false,
  /** How each useCachedPromise run settled, in order: "resolved" or "rejected". */
  cacheSettled: [] as string[],
  /** Each launchCommand call's options, in order. */
  launched: [] as { name: string; type: string; context?: unknown }[],
  /** launchCommand rejects (a menu-bar command he never activated). */
  failLaunch: false,
  /** Each getContent call's options, in order. */
  contentCalls: [] as { format?: string; tabId?: number }[],
  /** useCachedPromise's store, keyed as the real one is (the function's source plus its arguments). */
  cache: new Map<string, unknown>(),
  /** Each useCachedPromise call: the function's source, its arguments, and whether it was told to run. */
  cachedCalls: [] as { fn: string; args: unknown[]; execute: boolean }[],
});

export const fake = { kv: new Map<string, string>(), ...initial() };

export function resetFake() {
  Object.assign(fake, initial());
  fake.kv.clear();
}

mock.module("@raycast/api", () => ({
  Action: stub("Action"),
  ActionPanel: stub("ActionPanel"),
  Detail: stub("Detail"),
  Form: stub("Form"),
  List: stub("List"),
  MenuBarExtra: stub("MenuBarExtra"),
  LaunchType: { UserInitiated: "userInitiated", Background: "background" },
  launchCommand: async (o: { name: string; type: string; context?: unknown }) => {
    fake.launched.push(o);
    if (fake.failLaunch) throw new Error("command not activated");
  },
  Icon: stub("Icon"),
  Color: stub("Color"),
  Keyboard: stub("Keyboard"),
  Alert: stub("Alert"),
  Toast: { Style: { Success: "success", Failure: "failure", Animated: "animated" } },
  environment: {
    supportPath: tmp,
    assetsPath: tmp,
    canAccess: (api: { gate?: string }) => !!api?.gate && fake.access.has(api.gate),
  },
  // The real AI.ask (api 2.11.1): a Promise<string> that also emits "data" chunks, aborted by `signal`.
  AI: {
    gate: "AI",
    ask: (prompt: string, o: { creativity?: unknown; signal?: AbortSignal } = {}) => {
      fake.asked.push({ prompt, creativity: o.creativity, signal: !!o.signal });
      const listeners: ((d: string) => void)[] = [];
      const p = new Promise<string>((resolve, reject) => {
        o.signal?.addEventListener("abort", () =>
          fake.aiAbortResolves ? resolve("partial") : reject(new Error("AbortError")),
        );
        setTimeout(() => {
          if (fake.aiHold) return;
          for (const c of fake.aiChunks) for (const l of listeners) l(c);
          resolve(fake.aiChunks.join(""));
        }, 5);
      }) as Promise<string> & { on: (e: string, l: (d: string) => void) => void };
      p.on = (e, l) => void (e === "data" && listeners.push(l));
      return p;
    },
  },
  // Tagged so environment.canAccess can tell which gated API it was handed.
  BrowserExtension: {
    gate: "BrowserExtension",
    getTabs: async () => {
      if (typeof fake.tabs === "string") throw new Error(fake.tabs);
      return fake.tabs;
    },
    getContent: async (o: { format?: string; tabId?: number } = {}) => {
      fake.contentCalls.push(o);
      const text = o.tabId === undefined ? undefined : fake.tabContent.get(o.tabId);
      if (text === undefined) throw new Error("Could not read the tab");
      return text;
    },
  },
  getPreferenceValues: () => ({ ...fake.prefs }),
  LocalStorage: {
    getItem: async (k: string) => {
      if (fake.failReads) throw new Error("LocalStorage read failed");
      return fake.kv.get(k);
    },
    setItem: async (k: string, v: string) => {
      if (fake.failWrites) throw new Error("LocalStorage write failed");
      fake.kv.set(k, v);
    },
    removeItem: async (k: string) => void fake.kv.delete(k),
  },
  useNavigation: () => ({
    push: (el: ReactElement) => fake.nav.pushed.push(el),
    pop: () => fake.nav.pops++,
  }),
  // Hands back the recorded toast, so a later `toast.style = …` on the handle shows in fake.toasts.
  showToast: async (t: Toasted) => {
    fake.toasts.push(t);
    fake.shown.push({ ...t });
    // Not enumerable, so toEqual on fake.toasts ignores it; configurable, because a shared constant
    // (result.tsx STOPPING) reaches showToast more than once and gets it defined again.
    Object.defineProperty(t, "hide", { value: async () => void fake.hidden.push(t), configurable: true });
    return t;
  },
  showHUD: async (m: string) => void fake.huds.push(m),
  confirmAlert: async (o: { title?: string }) => {
    fake.alerts.push(o.title ?? "");
    return fake.confirm;
  },
  // Counts once the call settles, so a caller that doesn't await it reads 0.
  openExtensionPreferences: async () => {
    await Bun.sleep(5);
    fake.prefsOpened++;
  },
  closeMainWindow: async () => void fake.windowCloses++,
  Clipboard: {
    copy: async (t: string) => {
      if (fake.failCopy) throw new Error("clipboard unavailable");
      fake.copied.push(t);
    },
    paste: async (t: string, options?: unknown) => {
      fake.pasted.push(t);
      fake.pasteOptions.push(options);
    },
    readText: async () => fake.clipboard,
  },
  getFrontmostApplication: async () =>
    fake.finderFront
      ? { name: "Finder", bundleId: "com.apple.finder" }
      : { name: "TextEdit", bundleId: "com.apple.TextEdit" },
  getSelectedFinderItems: async () => fake.finderPaths.map((path) => ({ path })),
  getSelectedText: async () => fake.selected,
}));

mock.module("@raycast/utils", () => ({
  // The real hook's contract (utils 2.3.2 module.js): usePromise reads LocalStorage.getItem(key) once
  // per key and JSON-parses it; setValue/removeValue write through LocalStorage and update `value`.
  useLocalStorage: <T>(key: string, initialValue?: T) => {
    const [state, setState] = hooks.useState<{ value: T | undefined; isLoading: boolean }>({
      value: undefined,
      isLoading: true,
    });
    hooks.useEffect(() => {
      fake.localStorageReads.push(key);
      Promise.resolve()
        .then(() => (fake.failReads ? Promise.reject(new Error("LocalStorage read failed")) : fake.kv.get(key)))
        .then(
          (item) =>
            setState({ value: item !== undefined ? (JSON.parse(item) as T) : initialValue, isLoading: false }),
          () => setState({ value: undefined, isLoading: false }),
        );
    }, [key]);
    return {
      ...state,
      setValue: async (v: T) => {
        fake.kv.set(key, JSON.stringify(v));
        setState({ value: v, isLoading: false });
      },
      removeValue: async () => {
        fake.kv.delete(key);
        setState({ value: undefined, isLoading: false });
      },
    };
  },
  // The real one (utils 2.3.2) is showToast with style Failure, its message defaulting to the error's.
  showFailureToast: async (e: unknown, o: { title?: string; message?: string } = {}) => {
    const t = {
      style: "failure",
      title: o.title ?? "Something went wrong",
      message: o.message ?? (e instanceof Error ? e.message : String(e)),
    } as Toasted;
    fake.toasts.push(t);
    fake.shown.push({ ...t });
    return t;
  },
  // The extension half of the real createDeeplink (utils 2.3.2, dist/module.js), with this
  // extension's owner and name: the deeplink tests read `context` back out of what it builds.
  createDeeplink: (o: { command: string; launchType?: string; context?: unknown }) => {
    let params = "";
    if (o.launchType) params += "&launchType=" + encodeURIComponent(o.launchType);
    if (o.context) params += "&context=" + encodeURIComponent(JSON.stringify(o.context));
    return `raycast://extensions/michaelhixon/fabric-patterns/${o.command}${params ? "?" + params.slice(1) : ""}`;
  },
  usePromise: () => {
    const [, rerender] = hooks.useState(0);
    const revalidate = () => {
      if (fake.relist === undefined) return;
      const next = fake.relist;
      fake.relist = undefined;
      setTimeout(() => {
        fake.promiseData = next;
        rerender((n) => n + 1);
      }, 5);
    };
    return { data: fake.promiseData, isLoading: false, error: undefined, revalidate };
  },
  // The real hook's contract (utils 2.3.2): the cached value at once, then it runs fn(...args) and
  // stores what resolves; a rejection calls onError and leaves the cache and data alone.
  useCachedPromise: <A extends unknown[], T>(
    fn: (...a: A) => Promise<T>,
    args: A,
    opts: { execute?: boolean; onError?: (e: unknown) => void } = {},
  ) => {
    const key = fn.toString() + JSON.stringify(args);
    const execute = opts.execute !== false;
    const [state, setState] = hooks.useState(() => ({
      data: fake.cache.get(key) as T | undefined,
      isLoading: execute,
      error: undefined as Error | undefined,
    }));
    hooks.useEffect(() => {
      fake.cachedCalls.push({ fn: fn.toString(), args, execute });
      if (!execute) return;
      setState((s) => ({ ...s, isLoading: true }));
      fn(...args).then(
        (data) => {
          fake.cache.set(key, data);
          fake.cacheSettled.push("resolved");
          setState({ data, isLoading: false, error: undefined });
        },
        (e) => {
          fake.cacheSettled.push("rejected");
          opts.onError?.(e);
          setState((s) => ({ ...s, isLoading: false, error: e as Error }));
        },
      );
    }, [key, execute]);
    return { ...state, revalidate: () => {} };
  },
}));
