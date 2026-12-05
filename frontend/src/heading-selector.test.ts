import { beforeEach, describe, expect, it, vi } from "vitest";

import { createHeadingTree, type HeadingTreeOptions } from "./heading-selector";
import type { Heading } from "./api";

// jsdom does not implement scrollIntoView.
HTMLElement.prototype.scrollIntoView = () => {};

function heading(id: string, fileId: string, outline: string[]): Heading {
  return { id, file_id: fileId, title: outline[outline.length - 1], outline, tags: [], todo: null, stable: true };
}

const headings: Heading[] = [
  heading("h-work", "work", ["Work"]),
  heading("h-projects", "work", ["Work", "Projects"]),
  heading("h-alpha", "work", ["Work", "Projects", "Alpha"]),
  heading("h-beta", "work", ["Work", "Projects", "Beta"]),
  heading("h-other", "other", ["Other"])
];

function build(overrides: Partial<HeadingTreeOptions> = {}): {
  root: HTMLElement;
  onSelect: ReturnType<typeof vi.fn>;
} {
  const onSelect = vi.fn();
  const root = createHeadingTree({
    headings,
    fileId: "work",
    currentHeadingId: "h-beta",
    onSelect,
    ...overrides
  });
  document.body.append(root);
  return { root, onSelect };
}

function item(root: HTMLElement, headingId: string): HTMLElement {
  const element = root.querySelector<HTMLElement>(`[data-heading-id="${headingId}"]`);
  if (element === null) {
    throw new Error(`No tree item for ${headingId}`);
  }
  return element;
}

function fileItem(root: HTMLElement, fileId: string): HTMLElement {
  const element = root.querySelector<HTMLElement>(`[data-file-id="${fileId}"]`);
  if (element === null) {
    throw new Error(`No tree item for file ${fileId}`);
  }
  return element;
}

function press(target: HTMLElement, key: string): void {
  target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
}

function labelText(element: HTMLElement): string {
  const label = element.querySelector(".heading-tree-node-label");
  return (label?.textContent ?? element.textContent ?? "").trim();
}

function visibleItems(root: HTMLElement): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>('[role="treeitem"]')].filter(
    (element) => !element.hidden && element.closest('[role="group"][hidden]') === null
  );
}

function tabStop(root: HTMLElement): HTMLElement | null {
  const stops = visibleItems(root).filter((element) => element.tabIndex === 0);
  return stops.length === 1 ? stops[0] : null;
}

beforeEach(() => {
  document.body.replaceChildren();
});

describe("heading tree structure", () => {
  it("has one tree with an accessible name, tree items, and groups", () => {
    const { root } = build();
    const trees = root.querySelectorAll('[role="tree"]');
    expect(trees).toHaveLength(1);
    expect(trees[0].getAttribute("aria-label")).toBe("Headings");
    expect(root.querySelectorAll('[role="treeitem"]').length).toBe(7);
    expect(root.querySelectorAll('[role="group"]').length).toBeGreaterThan(0);
  });

  it("marks exactly one visible item as the tab stop", () => {
    const { root } = build();
    expect(tabStop(root)?.getAttribute("data-heading-id")).toBe("h-beta");
  });

  it("matches aria-expanded with group visibility for every branch", () => {
    const { root } = build();
    // Expand everything first.
    for (const element of [...root.querySelectorAll<HTMLElement>('[aria-expanded="false"]')]) {
      press(element, "ArrowRight");
    }
    for (const element of [...root.querySelectorAll<HTMLElement>('[role="treeitem"][aria-expanded]')]) {
      const group = element.querySelector<HTMLElement>(':scope > [role="group"]');
      expect(element.getAttribute("aria-expanded")).toBe(group === null || group.hidden ? "false" : "true");
    }
  });
});

describe("disabled nodes", () => {
  it("keeps the current heading focusable but not selectable", () => {
    const { root, onSelect } = build();
    const current = item(root, "h-beta");
    expect(current.getAttribute("aria-disabled")).toBe("true");
    press(current, "Enter");
    press(current, " ");
    expect(onSelect).not.toHaveBeenCalled();
    // Arrow navigation still reaches it: from Alpha, ArrowDown lands on Beta.
    const alpha = item(root, "h-alpha");
    press(alpha, "ArrowDown");
    expect(document.activeElement).toBe(current);
  });

  it("keeps other-file headings focusable but not selectable", () => {
    const { root, onSelect } = build();
    const other = item(root, "h-other");
    expect(other.getAttribute("aria-disabled")).toBe("true");
    other.click();
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("keeps the current heading's parent in the arrow path", () => {
    const { root } = build({ currentHeadingId: "h-projects" });
    const projects = item(root, "h-projects");
    expect(projects.getAttribute("aria-disabled")).toBe("true");
    // Beta sits under the disabled Projects node. From Beta, ArrowLeft must
    // move to Projects even though Projects cannot be selected.
    press(item(root, "h-beta"), "ArrowLeft");
    expect(document.activeElement).toBe(projects);
  });
});

describe("arrow key navigation", () => {
  it("expands a collapsed parent on ArrowRight and moves to the first child on the next press", () => {
    const { root } = build();
    const projects = item(root, "h-projects");
    press(projects, "ArrowRight");
    // Alpha starts collapsed; ArrowRight expands Projects' own group here.
    const alphaGroup = projects.querySelector<HTMLElement>(':scope > [role="group"]');
    expect(alphaGroup?.hidden).toBe(false);
    expect(projects.getAttribute("aria-expanded")).toBe("true");
    // Focus stays on Projects, so a second press moves to the first child.
    press(projects, "ArrowRight");
    expect(document.activeElement).toBe(item(root, "h-alpha"));
  });

  it("collapses an open parent on ArrowLeft", () => {
    const { root } = build();
    const projects = item(root, "h-projects");
    press(projects, "ArrowLeft");
    const alphaGroup = projects.querySelector<HTMLElement>(':scope > [role="group"]');
    expect(alphaGroup?.hidden).toBe(true);
    expect(projects.getAttribute("aria-expanded")).toBe("false");
  });

  it("moves only among visible items with ArrowDown, ArrowUp, Home, and End", () => {
    const { root } = build();
    // The other file starts collapsed, so its heading is not visible.
    const visibleTexts = visibleItems(root).map(labelText);
    expect(visibleTexts).not.toContain("Other");
    const beta = item(root, "h-beta");
    press(beta, "ArrowDown");
    expect(document.activeElement).toBe(fileItem(root, "other"));
    press(fileItem(root, "other"), "ArrowUp");
    expect(document.activeElement).toBe(beta);
    press(beta, "Home");
    expect(document.activeElement).toBe(fileItem(root, "work"));
    press(fileItem(root, "work"), "End");
    expect(document.activeElement).toBe(fileItem(root, "other"));
  });

  it("keeps the roving tab stop in sync with the focus", () => {
    const { root } = build();
    const beta = item(root, "h-beta");
    // Beta -> Alpha -> Projects.
    press(beta, "ArrowUp");
    expect(document.activeElement).toBe(item(root, "h-alpha"));
    press(item(root, "h-alpha"), "ArrowUp");
    expect(tabStop(root)).toBe(item(root, "h-projects"));
    expect(document.activeElement).toBe(item(root, "h-projects"));
  });
});

describe("selection", () => {
  it("selects an enabled node exactly once with Enter and with Space", () => {
    const { root, onSelect } = build();
    const alpha = item(root, "h-alpha");
    press(alpha, "Enter");
    press(alpha, " ");
    expect(onSelect).toHaveBeenCalledTimes(2);
    expect(onSelect.mock.calls[0][0].id).toBe("h-alpha");
    expect(alpha.classList.contains("heading-tree-selected")).toBe(true);
  });

  it("confirms with Enter on the selected heading, but not with Space", () => {
    const onConfirm = vi.fn();
    const { root, onSelect } = build({ onConfirm });
    const alpha = item(root, "h-alpha");
    press(alpha, "Enter");
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onConfirm).not.toHaveBeenCalled();
    press(alpha, " ");
    expect(onConfirm).not.toHaveBeenCalled();
    press(alpha, "Enter");
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(onConfirm.mock.calls[0][0].id).toBe("h-alpha");
  });

  it("selects, not confirms, when Enter lands on another heading", () => {
    const onConfirm = vi.fn();
    const { root, onSelect } = build({ onConfirm });
    press(item(root, "h-alpha"), "Enter");
    press(item(root, "h-projects"), "Enter");
    expect(onConfirm).not.toHaveBeenCalled();
    expect(onSelect).toHaveBeenCalledTimes(2);
    expect(onSelect.mock.calls[1][0].id).toBe("h-projects");
  });

  it("does not confirm a disabled heading", () => {
    const onConfirm = vi.fn();
    const { root } = build({ onConfirm });
    const beta = item(root, "h-beta");
    press(beta, "Enter");
    press(beta, "Enter");
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it("selects through a click", () => {
    const { root, onSelect } = build();
    item(root, "h-alpha").click();
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect.mock.calls[0][0].id).toBe("h-alpha");
  });
});

describe("clicks on tree item children", () => {
  it("selects an enabled heading when its label is clicked", () => {
    const { root, onSelect } = build();
    const label = item(root, "h-alpha").querySelector(".heading-tree-node-label");
    expect(label).not.toBeNull();
    label!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect.mock.calls[0][0].id).toBe("h-alpha");
    expect(item(root, "h-alpha").classList.contains("heading-tree-selected")).toBe(true);
  });

  it("toggles a disabled file node when its label is clicked", () => {
    const { root, onSelect } = build();
    const other = fileItem(root, "other");
    const label = other.querySelector(".heading-tree-node-label");
    expect(label).not.toBeNull();
    label!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(onSelect).not.toHaveBeenCalled();
    expect(other.getAttribute("aria-expanded")).toBe("true");
    expect(item(root, "h-other").hidden).toBe(false);
    // A second click collapses it again.
    label!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(other.getAttribute("aria-expanded")).toBe("false");
  });

  it("does not select the disabled current heading when its label is clicked", () => {
    const { root, onSelect } = build();
    const label = item(root, "h-beta").querySelector(".heading-tree-node-label");
    label!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(onSelect).not.toHaveBeenCalled();
    expect(item(root, "h-beta").classList.contains("heading-tree-selected")).toBe(false);
  });

  it("does nothing when the click target is outside any tree item", () => {
    const { root, onSelect } = build();
    const treeElement = root.querySelector('[role="tree"]');
    expect(treeElement).not.toBeNull();
    treeElement!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(onSelect).not.toHaveBeenCalled();
  });
});

describe("search", () => {
  function typeSearch(root: HTMLElement, value: string): void {
    const search = root.querySelector<HTMLInputElement>(".heading-tree-search");
    if (search === null) {
      throw new Error("No search input");
    }
    search.value = value;
    search.dispatchEvent(new Event("input"));
  }

  it("hides non-matches and keeps the matching ancestor path navigable", () => {
    const { root } = build();
    typeSearch(root, "alpha");
    const visibleTexts = visibleItems(root).map(labelText);
    expect(visibleTexts).toContain("Alpha");
    expect(visibleTexts).toContain("Work");
    expect(visibleTexts).toContain("Projects");
    expect(visibleTexts).not.toContain("Beta");
    expect(visibleTexts).not.toContain("Other");
    // The path is expanded and navigable: from Projects, ArrowDown reaches Alpha.
    press(item(root, "h-projects"), "ArrowDown");
    expect(document.activeElement).toBe(item(root, "h-alpha"));
  });

  it("moves the roving tab stop away from a newly hidden item", () => {
    const { root } = build();
    // Focus Beta, then search for Alpha so Beta becomes hidden.
    item(root, "h-beta").focus();
    typeSearch(root, "alpha");
    expect(item(root, "h-beta").hidden).toBe(true);
    const stop = tabStop(root);
    expect(stop).not.toBeNull();
    expect(stop?.hidden).toBe(false);
    expect(document.activeElement).toBe(root.querySelector<HTMLInputElement>(".heading-tree-search"));
  });

  it("restores the original open state when the search is cleared", () => {
    const { root } = build();
    typeSearch(root, "alpha");
    typeSearch(root, "");
    expect(item(root, "h-beta").hidden).toBe(false);
    expect(item(root, "h-alpha").hidden).toBe(false);
    // The path to the current heading is open again, Alpha is collapsed.
    const projects = item(root, "h-projects");
    expect(projects.getAttribute("aria-expanded")).toBe("true");
    const work = item(root, "h-work");
    expect(work.getAttribute("aria-expanded")).toBe("true");
    expect(fileItem(root, "other").getAttribute("aria-expanded")).toBe("false");
    expect(tabStop(root)?.getAttribute("data-heading-id")).toBe("h-beta");
  });

  it("does not show children only because their parent matches", () => {
    const { root } = build();
    typeSearch(root, "projects");
    const visibleTexts = visibleItems(root).map(labelText);
    expect(visibleTexts).toContain("Projects");
    expect(visibleTexts).not.toContain("Alpha");
    expect(visibleTexts).not.toContain("Beta");
  });

  it("lets extra terms match an ancestor of the hit", () => {
    const { root } = build();
    typeSearch(root, "proj alpha");
    const visibleTexts = visibleItems(root).map(labelText);
    expect(visibleTexts).toContain("Alpha");
    expect(visibleTexts).not.toContain("Beta");
    // Projects is only an ancestor here, because "alpha" is not in its label.
    expect(item(root, "h-projects").classList.contains("heading-tree-context")).toBe(true);
    expect(item(root, "h-alpha").classList.contains("heading-tree-context")).toBe(false);
  });

  it("finds a heading through a compact fuzzy match and marks the matched letters", () => {
    const { root } = build();
    typeSearch(root, "alpa");
    expect(visibleItems(root).map(labelText)).toContain("Alpha");
    const marks = [...item(root, "h-alpha").querySelectorAll("mark")].map((mark) => mark.textContent);
    expect(marks).toEqual(["Alp", "a"]);
  });

  it("removes the marks and the context dimming when the search is cleared", () => {
    const { root } = build();
    typeSearch(root, "alpha");
    typeSearch(root, "");
    expect(root.querySelectorAll("mark")).toHaveLength(0);
    expect(root.querySelectorAll(".heading-tree-context")).toHaveLength(0);
    expect(labelText(item(root, "h-alpha"))).toBe("Alpha");
  });

  it("shows the hidden children of a hit when the user expands it", () => {
    const { root } = build();
    typeSearch(root, "projects");
    const projects = item(root, "h-projects");
    expect(projects.getAttribute("aria-expanded")).toBe("false");
    press(projects, "ArrowRight");
    expect(projects.getAttribute("aria-expanded")).toBe("true");
    const visibleTexts = visibleItems(root).map(labelText);
    expect(visibleTexts).toContain("Alpha");
    expect(visibleTexts).toContain("Beta");
  });

  it("moves from the search field to the first selectable hit with ArrowDown", () => {
    const { root, onSelect } = build();
    const search = root.querySelector<HTMLInputElement>(".heading-tree-search");
    if (search === null) {
      throw new Error("No search field");
    }
    search.focus();
    typeSearch(root, "alpha");
    press(search, "ArrowDown");
    // Work and Projects are only context, so the focus skips them.
    expect(document.activeElement).toBe(item(root, "h-alpha"));
    press(item(root, "h-alpha"), "Enter");
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect.mock.calls[0][0].id).toBe("h-alpha");
  });

  it("moves from the search field to the first hit with Enter, without selecting it", () => {
    const { root, onSelect } = build();
    const search = root.querySelector<HTMLInputElement>(".heading-tree-search");
    if (search === null) {
      throw new Error("No search field");
    }
    search.focus();
    typeSearch(root, "a");
    press(search, "Enter");
    // "a" matches Alpha and Beta. Alpha comes first and can be selected.
    expect(document.activeElement).toBe(item(root, "h-alpha"));
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("skips hits that cannot be selected", () => {
    // The clock belongs to the other file, so all work headings are disabled.
    const { root } = build({ fileId: "other", currentHeadingId: "h-other-none" });
    const search = root.querySelector<HTMLInputElement>(".heading-tree-search");
    if (search === null) {
      throw new Error("No search field");
    }
    search.focus();
    // "o" matches Work and Projects first, then Other.
    typeSearch(root, "o");
    press(search, "ArrowDown");
    expect(document.activeElement).toBe(item(root, "h-other"));
  });

  it("goes back to the search field with ArrowUp on the top item", () => {
    const { root } = build();
    const search = root.querySelector<HTMLInputElement>(".heading-tree-search");
    typeSearch(root, "alpha");
    const top = visibleItems(root)[0];
    top.focus();
    press(top, "ArrowUp");
    expect(document.activeElement).toBe(search);
  });

  it("moves to the current heading with ArrowDown when the search is empty", () => {
    const { root } = build();
    const search = root.querySelector<HTMLInputElement>(".heading-tree-search");
    if (search === null) {
      throw new Error("No search field");
    }
    search.focus();
    press(search, "ArrowDown");
    expect(document.activeElement).toBe(item(root, "h-beta"));
  });
});
