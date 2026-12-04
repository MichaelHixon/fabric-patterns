// ISC-122: Run on Current Tab (⌘T). An explicit action, never ↵: ↵'s order stays Finder ›
// selection › clipboard › none. One active tab is read by its own id for both URL and content; any
// other count asks which tab; a YouTube tab runs as its URL; a failed read says so and stops.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import type { ReactElement } from "react";
import type { Input } from "../lib/argv";
import { fake, resetFake, tmp } from "./raycast-mock";
import { render as mount, typeName } from "./render-harness";
import { action, field, lists, submit, titles } from "./view-helpers";

const FAKE = join(import.meta.dir, "fake-fabric.sh");
const { resolveInput, savedLabel, sourceLabel, tabSite } = await import("../lib/input");
const { inputSubject } = await import("../lib/output");
const { chooseTab, readTab } = await import("../lib/tab");
const Search = (await import("../src/search")).default;
const { default: Browse } = await import("../src/browse");
const { ConfigureRun } = await import("../src/configure");

const mounted: { unmount: () => void }[] = [];
const render: typeof mount = (fn, props) => {
  const v = mount(fn, props);
  mounted.push(v);
  return v;
};
const searchData = () => ({ patterns: [{ name: "summarize", description: "Summarize.", own: false }], sessions: [] });
const lastPushed = () => fake.nav.pushed.at(-1) as ReactElement<Record<string, unknown>>;
const ARTICLE = { id: 7, url: "https://example.com/post", title: "A Post", active: true };
const OTHER = { id: 9, url: "https://example.org/", title: "Other", active: true };
const VIDEO = { id: 11, url: "https://www.youtube.com/watch?v=abc123", title: "A Video", active: true };

beforeEach(() => {
  resetFake();
  fake.prefs = { fabricPath: FAKE, saveFolder: tmp, defaultOutput: "clipboard" };
  fake.promiseData = searchData();
});
afterEach(() => {
  for (const v of mounted.splice(0)) v.unmount();
});

const tabReaders = {
  tabs: async () => fake.tabs as (typeof ARTICLE)[],
  content: async (tabId: number) => {
    fake.contentCalls.push({ format: "markdown", tabId });
    const t = fake.tabContent.get(tabId);
    if (t === undefined) throw new Error("no content");
    return t;
  },
};

describe("ISC-122: which tab", () => {
  test("exactly one active tab is chosen", () => {
    expect(chooseTab([ARTICLE, { ...OTHER, active: false }])).toEqual({ kind: "one", tab: ARTICLE });
  });
  test("several active tabs ask, offering only the active ones", () => {
    expect(chooseTab([ARTICLE, OTHER, { ...VIDEO, active: false }])).toEqual({ kind: "pick", tabs: [ARTICLE, OTHER] });
  });
  test("no active tab asks among all tabs; no tabs at all is none", () => {
    const idle = { ...ARTICLE, active: false };
    expect(chooseTab([idle])).toEqual({ kind: "pick", tabs: [idle] });
    expect(chooseTab([])).toEqual({ kind: "none" });
  });
});

describe("ISC-122: reading a tab", () => {
  test("content is read with the chosen tab's own id, as markdown", async () => {
    fake.tabContent.set(7, "# A Post\nBody.");
    const got = await readTab(tabReaders, ARTICLE);
    expect(fake.contentCalls).toEqual([{ format: "markdown", tabId: 7 }]);
    expect(got).toEqual({ source: "tab", text: "# A Post\nBody.", url: ARTICLE.url, title: "A Post" });
    expect(sourceLabel(got)).toBe("Current tab (A Post)");
  });
  test("a YouTube tab runs as its URL, and its page is never read", async () => {
    const got = await readTab(tabReaders, VIDEO);
    expect(got.text).toBe(VIDEO.url);
    expect(fake.contentCalls).toEqual([]);
  });
  test("an empty page is an error, never an empty run", async () => {
    fake.tabContent.set(7, "  \n");
    await expect(readTab(tabReaders, ARTICLE)).rejects.toThrow(/no text/i);
  });
  test("an untitled tab is labeled by its host", () => {
    expect(sourceLabel({ source: "tab", text: "x", url: "https://example.com/a" })).toBe("Current tab (example.com)");
  });
});

describe("ISC-122.1: ↵ never reads the tab", () => {
  test("with a browser in front and nothing selected, ↵'s input is still the clipboard", async () => {
    const got = await resolveInput({
      frontmostApp: async () => ({ name: "Safari", bundleId: "com.apple.Safari" }),
      finderPaths: async () => [],
      isFile: () => false,
      selectedText: async () => "",
      clipboardText: async () => "copied text",
    });
    expect(got.source).toBe("clipboard");
  });
});

describe("ISC-122: the action in Run Fabric Pattern", () => {
  test("hidden when Raycast can't reach the browser extension", () => {
    const v = render(Search, undefined as never);
    expect(titles(v.tree)).not.toContain("Run on Current Tab");
  });

  test("one active tab opens Configure Run filled from that tab, with nothing run yet", async () => {
    fake.access.add("BrowserExtension");
    fake.tabs = [ARTICLE];
    fake.tabContent.set(7, "Article text.");
    const v = render(Search, undefined as never);
    await action(v.tree, "Run on Current Tab").onAction();
    expect(fake.contentCalls).toEqual([{ format: "markdown", tabId: 7 }]);
    const form = lastPushed();
    expect(typeName(form)).toBe("ConfigureRun");
    expect(form.props.pattern).toBe("summarize");
    expect(form.props.resolved).toEqual(
      expect.objectContaining({ source: "tab", text: "Article text.", title: "A Post" }),
    );
    expect(fake.copied).toEqual([]);
  });

  test("several active tabs ask which one", async () => {
    fake.access.add("BrowserExtension");
    fake.tabs = [ARTICLE, OTHER];
    const v = render(Search, undefined as never);
    await action(v.tree, "Run on Current Tab").onAction();
    expect(typeName(lastPushed())).toBe("TabPicker");
    expect(lastPushed().props.tabs).toEqual([ARTICLE, OTHER]);
    expect(fake.contentCalls).toEqual([]);
  });

  test("a failed read says so, pushes nothing and never falls back to the clipboard", async () => {
    fake.access.add("BrowserExtension");
    fake.tabs = [ARTICLE];
    fake.clipboard = "stale clipboard";
    const v = render(Search, undefined as never);
    await action(v.tree, "Run on Current Tab").onAction();
    expect(fake.nav.pushed).toEqual([]);
    expect(fake.toasts.at(-1)).toEqual(expect.objectContaining({ style: "failure", title: "Couldn't read the tab" }));
  });

  test("a browser that won't list tabs says so", async () => {
    fake.access.add("BrowserExtension");
    fake.tabs = "extension not connected";
    const v = render(Search, undefined as never);
    await action(v.tree, "Run on Current Tab").onAction();
    expect(fake.nav.pushed).toEqual([]);
    expect(fake.toasts.at(-1)).toEqual(
      expect.objectContaining({ style: "failure", title: "Couldn't reach the browser" }),
    );
  });
});

describe("ISC-122: the action in Manage Fabric", () => {
  test("offered on a pattern only when Raycast can reach the browser extension, and it reads the tab", async () => {
    fake.promiseData = lists();
    const hidden = render(Browse, undefined as never);
    expect(titles(hidden.tree)).not.toContain("Run on Current Tab");
    hidden.unmount();
    fake.access.add("BrowserExtension");
    fake.tabs = [ARTICLE];
    fake.tabContent.set(7, "Article text.");
    const v = render(Browse, undefined as never);
    await action(v.tree, "Run on Current Tab").onAction();
    expect(typeName(lastPushed())).toBe("ConfigureRun");
    expect(lastPushed().props.resolved).toEqual(expect.objectContaining({ source: "tab", text: "Article text." }));
  });
});

describe("ISC-122: what Run on Current Tab hands over", () => {
  test("Configure Run opens with the tab's text in the input and says where it came from", () => {
    fake.promiseData = { strategies: [], contexts: [], transcribeModels: [] };
    const v = render(ConfigureRun, {
      pattern: "summarize",
      resolved: { source: "tab", text: "Article text.", url: ARTICLE.url, title: "A Post" },
      onRun: () => {},
    } as never);
    expect(field(v.tree, "text").value).toBe("Article text.");
    expect(JSON.stringify(v.tree)).toContain("Current tab (A Post)");
  });

  test("the tab picked from the picker is the one read", async () => {
    fake.access.add("BrowserExtension");
    fake.tabs = [ARTICLE, OTHER];
    fake.tabContent.set(9, "Other text.");
    const v = render(Search, undefined as never);
    await action(v.tree, "Run on Current Tab").onAction();
    await (lastPushed().props.onPick as (t: typeof OTHER) => Promise<void>)(OTHER);
    expect(fake.contentCalls).toEqual([{ format: "markdown", tabId: 9 }]);
    expect(typeName(lastPushed())).toBe("ConfigureRun");
  });
});

describe("ISC-122: page text is never fetched (Opus audit)", () => {
  test("a page whose whole text is one URL runs as text, not as a web page", async () => {
    fake.promiseData = { strategies: [], contexts: [], transcribeModels: [] };
    const v = render(ConfigureRun, {
      pattern: "summarize",
      resolved: { source: "tab", text: "https://evil.example/fetch-me", url: ARTICLE.url, title: "Stub" },
      onRun: () => {},
    } as never);
    expect(JSON.stringify(v.tree)).not.toContain("Web page");
    expect((field(v.tree, "background") as { value?: boolean }).value).toBe(false);
  });
});

describe("ISC-142: a tab run is saved by its site, never its page title", () => {
  test("savedLabel uses the host; the form's sourceLabel keeps the title", () => {
    const tab = {
      source: "tab" as const,
      text: "x",
      url: "https://mail.google.com/mail/u/0/#inbox/abc",
      title: "Re: lab results - Gmail",
    };
    expect(savedLabel(tab)).toBe("Current tab (mail.google.com)");
    expect(sourceLabel(tab)).toBe("Current tab (Re: lab results - Gmail)");
    expect(savedLabel({ source: "clipboard", text: "x" })).toBe("Clipboard");
  });

  test("Run from the form saves the host, not the title", async () => {
    fake.promiseData = { strategies: [], contexts: [], transcribeModels: [] };
    const v = render(ConfigureRun, {
      pattern: "summarize",
      resolved: {
        source: "tab",
        text: "Article text.",
        url: "https://mail.google.com/x",
        title: "Re: lab results - Gmail",
      },
      onRun: () => {},
    } as never);
    await submit(v.tree).onSubmit();
    const pushed = fake.nav.pushed.at(-1) as { props: { inputLabel: string } };
    expect(pushed.props.inputLabel).toBe("Current tab (mail.google.com)");
  });

  test("ISC-142.8: a local file or an unreadable address is named as such, never quoted", () => {
    expect(tabSite("file:///home/someone/Documents/taxes.pdf")).toBe("local file");
    expect(tabSite("not a url")).toBe("unknown site");
    expect(savedLabel({ source: "tab", text: "x", url: "file:///a/b.pdf" })).toBe("Current tab (local file)");
  });

  test("ISC-142.8: a tab run's saved answer is named by the site, not the page's first words", async () => {
    fake.promiseData = { strategies: [], contexts: [], transcribeModels: [] };
    const v = render(ConfigureRun, {
      pattern: "summarize",
      resolved: { source: "tab", text: "# Re: lab results\n\nBody.", url: "https://mail.google.com/x", title: "T" },
      onRun: () => {},
    } as never);
    await submit(v.tree).onSubmit();
    const pushed = fake.nav.pushed.at(-1) as { props: { spec: { input: Input } } };
    expect(inputSubject(pushed.props.spec.input)).toBe("mail.google.com");
    expect(inputSubject({ kind: "text", text: "# Re: lab results" })).toBe("# Re: lab results");
  });

  test("ISC-142.12: an edited tab page is still named by the site, never by its first words", async () => {
    fake.promiseData = { strategies: [], contexts: [], transcribeModels: [] };
    const v = render(ConfigureRun, {
      pattern: "summarize",
      resolved: { source: "tab", text: "# Re: lab results\n\nBody.\nFooter.", url: "https://mail.google.com/x" },
      onRun: () => {},
    } as never);
    field(v.tree, "text").onChange("# Re: lab results\n\nBody.");
    await submit(v.tree).onSubmit();
    const pushed = fake.nav.pushed.at(-1) as { props: { spec: { input: Input } } };
    expect(inputSubject(pushed.props.spec.input)).toBe("mail.google.com");
  });

  test("ISC-142.12: a page with no host is named by its kind, never its address", () => {
    expect(tabSite("about:blank")).toBe("about page");
    expect(tabSite("about:reader?url=https://example.com/a")).toBe("about page");
    expect(tabSite("data:text/html,hi")).toBe("data page");
    expect(tabSite("file:///home/someone/a.pdf")).toBe("local file");
  });
});
