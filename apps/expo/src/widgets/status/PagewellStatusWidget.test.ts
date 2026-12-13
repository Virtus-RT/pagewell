import { describe, expect, it, vi } from "vitest";

// The widget function is serialized by the expo-widgets babel plugin and run
// in JavaScriptCore, where every @expo/ui export is a global returning plain
// `{ type, props }` nodes. These mocks reproduce that runtime so the tests run
// the same branching the extension runs.
const { component, modifier } = vi.hoisted(() => ({
  component:
    (type: string) =>
    (props: Record<string, unknown> = {}) => ({ type, props }),
  modifier:
    (name: string) =>
    (...args: unknown[]) => ({ $modifier: name, args }),
}));

vi.mock("expo-widgets", () => ({
  createWidget: (name: string, layout: unknown) => ({ name, layout }),
}));
vi.mock("@expo/ui/swift-ui", () => ({
  AccessoryWidgetBackground: component("AccessoryWidgetBackground"),
  HStack: component("HStack"),
  Image: component("Image"),
  Link: component("Link"),
  Spacer: component("Spacer"),
  Text: component("Text"),
  VStack: component("VStack"),
  ZStack: component("ZStack"),
}));
vi.mock("@expo/ui/swift-ui/modifiers", () => ({
  accessibilityElement: modifier("accessibilityElement"),
  accessibilityLabel: modifier("accessibilityLabel"),
  containerBackground: modifier("containerBackground"),
  font: modifier("font"),
  foregroundStyle: modifier("foregroundStyle"),
  frame: modifier("frame"),
  lineLimit: modifier("lineLimit"),
  minimumScaleFactor: modifier("minimumScaleFactor"),
  monospacedDigit: modifier("monospacedDigit"),
  widgetURL: modifier("widgetURL"),
}));

import { PagewellStatusLayout, statusWidget } from "./PagewellStatusWidget";
import {
  INBOX_URL,
  ONCALL_URL,
  type PagewellStatusProps,
  STATUS_WIDGET_NAME,
  statusProps,
} from "./summary";

interface Node {
  type: string;
  props: {
    children?: Node | Node[] | string;
    modifiers?: { $modifier: string; args: unknown[] }[];
    [key: string]: unknown;
  };
}

const render = PagewellStatusLayout as unknown as (
  props: Partial<PagewellStatusProps>,
  environment: { widgetFamily?: string; colorScheme?: string },
) => unknown;

/**
 * The test process compiles JSX with React's lazy jsx-runtime, while the
 * widget bundle's stub invokes function components immediately. Invoking each
 * component restores the widget semantics.
 */
function materialize(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(materialize).filter((child) => child !== null && child !== undefined);
  }
  if (value === null || value === undefined || typeof value !== "object") return value;
  const element = value as { type?: unknown; props?: Record<string, unknown> };
  if (typeof element.type !== "function") return value;
  const produced = (element.type as (props: unknown) => Node)(element.props ?? {});
  const props = { ...produced.props };
  if ("children" in props)
    props.children = materialize(props.children) as Node["props"]["children"];
  return { type: produced.type, props };
}

function layout(
  props: Partial<PagewellStatusProps>,
  environment: { widgetFamily?: string; colorScheme?: string },
): Node {
  return materialize(render(props, environment)) as Node;
}

function walk(node: Node | string | undefined, visit: (node: Node) => void): void {
  if (!node || typeof node === "string") return;
  visit(node);
  const children = node.props.children;
  for (const child of Array.isArray(children) ? children : [children]) {
    walk(child as Node | string | undefined, visit);
  }
}

function texts(root: Node): string[] {
  const found: string[] = [];
  walk(root, (node) => {
    const children = node.props.children;
    if (node.type === "Text" && typeof children === "string") found.push(children);
  });
  return found;
}

function modifierArgs(root: Node, name: string): unknown[][] {
  const found: unknown[][] = [];
  walk(root, (node) => {
    for (const entry of node.props.modifiers ?? [])
      if (entry.$modifier === name) found.push(entry.args);
  });
  return found;
}

const ready = statusProps("ready", { unread: 3, prompts: 1 }, true);
const families = ["systemSmall", "systemMedium", "accessoryCircular", "accessoryRectangular"];

describe("PagewellStatusWidget", () => {
  it("registers under the name the app config declares", () => {
    expect(statusWidget).toMatchObject({ name: STATUS_WIDGET_NAME });
  });

  it.each(families)("%s carries the unread count and the prompts count", (family) => {
    const shown = texts(layout(ready, { widgetFamily: family })).join(" ");
    expect(shown).toContain("3");
    expect(shown).toContain("1");
  });

  it.each(families)("%s opens the screen the props point at when tapped", (family) => {
    const urls = modifierArgs(layout(ready, { widgetFamily: family }), "widgetURL");
    expect(urls).toEqual([[INBOX_URL]]);
  });

  it("opens the on-call screen from the medium widget's third column", () => {
    const tree = layout(ready, { widgetFamily: "systemMedium" });
    const destinations: unknown[] = [];
    walk(tree, (node) => {
      if (node.type === "Link") destinations.push(node.props.destination);
    });
    expect(destinations).toEqual([INBOX_URL, INBOX_URL, ONCALL_URL]);
  });

  it("shows only counts and on-call words, never free text", () => {
    const allowed = new Set([
      "3",
      "1",
      "On call",
      "Pagewell",
      "unread",
      "waiting",
      "Unread",
      "Waiting",
      "3 unread",
      "1 waiting",
    ]);
    for (const family of families) {
      for (const text of texts(layout(ready, { widgetFamily: family }))) {
        expect(allowed.has(text), `${family}: ${text}`).toBe(true);
      }
    }
  });

  it("draws the placeholder state when WidgetKit gives it no props", () => {
    const tree = layout({}, { widgetFamily: "systemSmall" });
    expect(texts(tree)).toContain("Open to sign in");
    expect(modifierArgs(tree, "widgetURL")).toEqual([[INBOX_URL]]);
  });

  it("says counts are out of date when stale and keeps the on-call word", () => {
    const stale = statusProps("stale", { unread: 9, prompts: 9 }, true);
    const shown = texts(layout(stale, { widgetFamily: "systemSmall" }));
    expect(shown).toContain("Open to refresh");
    expect(shown).toContain("On call");
    expect(shown.join(" ")).not.toMatch(/9/);
  });

  it("follows the color scheme for the Home Screen background and clears it on the Lock Screen", () => {
    expect(
      modifierArgs(
        layout(ready, { widgetFamily: "systemSmall", colorScheme: "dark" }),
        "containerBackground",
      ),
    ).toEqual([["#141413", "widget"]]);
    expect(
      modifierArgs(
        layout(ready, { widgetFamily: "systemSmall", colorScheme: "light" }),
        "containerBackground",
      ),
    ).toEqual([["#FAF9F5", "widget"]]);
    expect(
      modifierArgs(layout(ready, { widgetFamily: "accessoryCircular" }), "containerBackground"),
    ).toEqual([["clear", "widget"]]);
  });

  it("speaks one summary for each widget, or one label per tap target on the medium widget", () => {
    for (const family of families) {
      const labels = modifierArgs(
        layout(ready, { widgetFamily: family }),
        "accessibilityLabel",
      ).flat();
      if (family === "systemMedium") {
        expect(labels).toEqual([ready.unreadLabel, ready.promptsLabel, ready.onCallText]);
      } else {
        expect(labels).toEqual([ready.a11y]);
      }
    }
  });
});
