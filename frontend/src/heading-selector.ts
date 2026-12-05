import type { Heading } from "./api";
import { matchTerm, parseQuery } from "./fuzzy-match";

export interface HeadingTreeOptions {
  headings: Heading[];
  /** Headings of other files are shown but disabled. */
  fileId: string;
  /** The heading the clock belongs to now. It is highlighted and cannot be picked. */
  currentHeadingId: string;
  onSelect: (heading: Heading) => void;
  /**
   * Called when the user presses Enter on the heading that is already
   * selected. The first Enter selects, the second one confirms.
   */
  onConfirm?: (heading: Heading) => void;
}

interface HeadingNode {
  /** Null for the synthetic file node at the top of each file group. */
  heading: Heading | null;
  fileId: string;
  /** The synthetic file nodes and the current heading cannot be selected. */
  disabled: boolean;
  parent: HeadingNode | null;
  children: HeadingNode[];
  /** The element with role="treeitem". */
  item: HTMLElement;
  /** The element with role="group", or null for a leaf. */
  group: HTMLElement | null;
  /** The element that shows the label text, with search matches marked. */
  label: HTMLElement;
  /** The plain label text, which the search matches against. */
  text: string;
}

/**
 * True when the node can be selected. Disabled nodes keep the keyboard focus
 * for tree traversal but never call onSelect.
 */
function isSelectable(node: HeadingNode): boolean {
  return !node.disabled;
}

/** Builds one node element with its ARIA tree roles. */
function createNode(
  label: string,
  fileId: string,
  disabled: boolean,
  parent: HeadingNode | null,
  hasChildren: boolean,
  attributes: [string, string][]
): HeadingNode {
  const item = document.createElement("div");
  item.className = "heading-tree-node";
  item.setAttribute("role", "treeitem");
  item.tabIndex = -1;
  if (disabled) {
    item.setAttribute("aria-disabled", "true");
  }
  for (const [name, value] of attributes) {
    item.setAttribute(name, value);
  }

  // The row holds the triangle and the label. The child group must follow the
  // row, not sit inside it: in one flex row, the group would start to the
  // right of the label, and each level would indent by a whole title.
  const row = document.createElement("div");
  row.className = "heading-tree-node-row";
  const labelText = document.createElement("span");
  labelText.className = "heading-tree-node-label";
  labelText.textContent = label;
  row.append(labelText);
  item.append(row);

  let group: HTMLElement | null = null;
  if (hasChildren) {
    group = document.createElement("div");
    group.className = "heading-tree-group";
    group.setAttribute("role", "group");
    group.hidden = true;
    item.setAttribute("aria-expanded", "false");
    item.append(group);
  }

  const node: HeadingNode = {
    heading: null,
    fileId,
    disabled,
    parent,
    children: [],
    item,
    group,
    label: labelText,
    text: label
  };
  if (parent === null) {
    return node;
  }
  parent.children.push(node);
  parent.group?.append(item);
  return node;
}

/** Build the tree and return its root element. */
export function createHeadingTree(options: HeadingTreeOptions): HTMLElement {
  const root = document.createElement("div");
  root.className = "heading-tree";

  const search = document.createElement("input");
  search.type = "search";
  search.className = "heading-tree-search";
  search.placeholder = "Search headings";

  const list = document.createElement("div");
  list.className = "heading-tree-list";

  const empty = document.createElement("p");
  empty.className = "heading-tree-empty";
  empty.hidden = true;
  empty.textContent = "No headings match";

  root.append(search, list, empty);

  const tree = document.createElement("div");
  tree.className = "heading-tree-root";
  tree.setAttribute("role", "tree");
  tree.setAttribute("aria-label", "Headings");
  list.append(tree);

  const allNodes: HeadingNode[] = [];
  const rootNodes: HeadingNode[] = [];
  const nodeByItem = new Map<HTMLElement, HeadingNode>();

  const files = new Map<string, HeadingNode>();
  const byFile = new Map<string, Heading[]>();
  for (const heading of options.headings) {
    const group = byFile.get(heading.file_id);
    if (group === undefined) {
      byFile.set(heading.file_id, [heading]);
    } else {
      group.push(heading);
    }
  }

  for (const [fileId] of byFile) {
    const fileNode = createNode(
      fileId === options.fileId ? fileId : `${fileId} - other file`,
      fileId,
      true,
      null,
      true,
      [["data-file-id", fileId]]
    );
    fileNode.item.classList.add("heading-tree-file");
    tree.append(fileNode.item);
    files.set(fileId, fileNode);
    rootNodes.push(fileNode);
    allNodes.push(fileNode);
    nodeByItem.set(fileNode.item, fileNode);
  }

  // Headings arrive in document order, so a heading's children directly
  // follow it. A stack of open nodes finds each heading's parent.
  const stack: { node: HeadingNode; level: number }[] = [];
  for (const [fileId, headings] of byFile) {
    stack.length = 0;
    for (const heading of headings) {
      const level = heading.outline.length;
      while (stack.length > 0 && stack[stack.length - 1].level >= level) {
        stack.pop();
      }
      const parent = stack.length > 0 ? stack[stack.length - 1].node : files.get(fileId);
      if (parent === undefined) {
        continue;
      }
      const nextIsDeeper =
        headings.indexOf(heading) + 1 < headings.length &&
        headings[headings.indexOf(heading) + 1].outline.length > level;
      const disabled = fileId !== options.fileId || heading.id === options.currentHeadingId;
      const node = createNode(
        nodeLabel(heading),
        fileId,
        disabled,
        parent,
        nextIsDeeper,
        [["data-heading-id", heading.id]]
      );
      node.heading = heading;
      if (heading.id === options.currentHeadingId) {
        node.item.classList.add("heading-tree-current");
      }
      allNodes.push(node);
      nodeByItem.set(node.item, node);
      stack.push({ node, level });
    }
  }

  /** The nodes the keyboard can reach right now, in DOM order. */
  const visibleNodes = (): HeadingNode[] => {
    const result: HeadingNode[] = [];
    const walk = (nodes: HeadingNode[]): void => {
      for (const node of nodes) {
        if (node.item.hidden) {
          continue;
        }
        result.push(node);
        if (node.group !== null && !node.group.hidden) {
          walk(node.children);
        }
      }
    };
    walk(rootNodes);
    return result;
  };

  /** Sets group visibility and aria-expanded together, so both stay in step. */
  const setExpanded = (node: HeadingNode, open: boolean): void => {
    if (node.group === null) {
      return;
    }
    node.group.hidden = !open;
    node.item.setAttribute("aria-expanded", open ? "true" : "false");
  };

  /**
   * Opens a node on a user action. A search can hide all children of a hit.
   * Then they are shown again, so the triangle never opens an empty group.
   */
  const openByUser = (node: HeadingNode): void => {
    if (node.children.every((child) => child.item.hidden)) {
      for (const child of node.children) {
        child.item.hidden = false;
      }
    }
    setExpanded(node, true);
  };

  /** Puts the roving tab stop on one node. All other items leave the tab order. */
  const setTabStop = (node: HeadingNode): void => {
    for (const other of allNodes) {
      other.item.tabIndex = -1;
    }
    node.item.tabIndex = 0;
  };

  /** The hits of the active search. Empty when the search field is empty. */
  let searchHits = new Set<HeadingNode>();

  /**
   * Moves the roving tab stop to the focused node. Without a focused node,
   * a search puts it on the first hit that can be selected, so the keyboard
   * reaches it first. Without a search, it goes to the current heading.
   */
  const updateRovingTabindex = (): void => {
    const visible = visibleNodes();
    const active = document.activeElement;
    const activeNode = active instanceof HTMLElement ? nodeByItem.get(active) : undefined;
    const fallback =
      searchHits.size > 0
        ? (visible.find((node) => searchHits.has(node) && isSelectable(node)) ??
          visible.find((node) => searchHits.has(node)))
        : visible.find((node) => node.heading !== null && node.heading.id === options.currentHeadingId);
    const target = activeNode !== undefined && visible.includes(activeNode) ? activeNode : fallback;
    if (target !== undefined) {
      setTabStop(target);
      return;
    }
    for (const node of allNodes) {
      node.item.tabIndex = -1;
    }
    if (visible.length > 0) {
      visible[0].item.tabIndex = 0;
    }
  };

  const select = (node: HeadingNode): void => {
    if (!isSelectable(node) || node.heading === null) {
      return;
    }
    options.onSelect(node.heading);
    for (const other of tree.querySelectorAll(".heading-tree-selected")) {
      other.classList.remove("heading-tree-selected");
    }
    node.item.classList.add("heading-tree-selected");
  };

  const focusNode = (node: HeadingNode | undefined): void => {
    if (node === undefined) {
      return;
    }
    setTabStop(node);
    node.item.focus();
  };

  /**
   * Resolves an event target to the tree item it belongs to. A click usually
   * lands on the label span inside the item, so the nearest ancestor item is
   * the owner. The containment check keeps the result inside this tree, and
   * the map lookup keeps out items this widget does not own.
   */
  const resolveNode = (target: EventTarget | null): HeadingNode | undefined => {
    if (!(target instanceof Element)) {
      return undefined;
    }
    const item = target.closest('[role="treeitem"]');
    if (!(item instanceof HTMLElement) || !tree.contains(item)) {
      return undefined;
    }
    return nodeByItem.get(item);
  };

  tree.addEventListener("click", (event: MouseEvent) => {
    const target = resolveNode(event.target);
    if (target === undefined) {
      return;
    }
    if (!isSelectable(target)) {
      // Disabled nodes only toggle their group, like the old disclosure.
      if (target.group !== null) {
        if (target.group.hidden) {
          openByUser(target);
        } else {
          setExpanded(target, false);
        }
      }
      return;
    }
    select(target);
  });

  tree.addEventListener("keydown", (event: KeyboardEvent) => {
    const handledKeys = [
      "ArrowDown",
      "ArrowUp",
      "ArrowLeft",
      "ArrowRight",
      "Home",
      "End",
      "Enter",
      " "
    ];
    if (!handledKeys.includes(event.key)) {
      return;
    }
    const node = resolveNode(event.target);
    if (node === undefined) {
      return;
    }
    const visible = visibleNodes();
    const index = visible.indexOf(node);
    const move = (target: HeadingNode | undefined): void => {
      if (target !== undefined) {
        event.preventDefault();
        focusNode(target);
      }
    };
    switch (event.key) {
      case "ArrowDown":
        move(visible[index + 1]);
        break;
      case "ArrowUp":
        if (index === 0) {
          // The top of the tree leads back to the search field.
          event.preventDefault();
          search.focus();
        } else {
          move(visible[index - 1]);
        }
        break;
      case "Home":
        move(visible[0]);
        break;
      case "End":
        move(visible[visible.length - 1]);
        break;
      case "ArrowRight":
        if (node.group !== null && node.group.hidden) {
          event.preventDefault();
          openByUser(node);
        } else {
          move(visible[index + 1]);
        }
        break;
      case "ArrowLeft":
        if (node.group !== null && !node.group.hidden) {
          event.preventDefault();
          setExpanded(node, false);
        } else {
          move(node.parent ?? undefined);
        }
        break;
      case "Enter":
        event.preventDefault();
        if (
          options.onConfirm !== undefined &&
          node.heading !== null &&
          node.item.classList.contains("heading-tree-selected")
        ) {
          options.onConfirm(node.heading);
        } else {
          select(node);
        }
        break;
      case " ":
        event.preventDefault();
        select(node);
        break;
    }
  });

  // ArrowDown and Enter move from the search field into the results, onto
  // the roving tab stop. That is the first selectable hit during a search.
  search.addEventListener("keydown", (event: KeyboardEvent) => {
    if (event.key !== "Enter" && event.key !== "ArrowDown") {
      return;
    }
    event.preventDefault();
    focusNode(visibleNodes().find((node) => node.item.tabIndex === 0));
  });

  /** Opens the current file and the path to the current heading, and shows all items. */
  const applyInitialOpenState = (): void => {
    searchHits = new Set();
    for (const node of allNodes) {
      node.item.hidden = false;
      node.item.classList.remove("heading-tree-context");
      markLabel(node, []);
    }
    const currentPath = pathOfCurrent(allNodes, options.currentHeadingId);
    for (const fileNode of rootNodes) {
      setExpanded(fileNode, fileNode.fileId === options.fileId);
    }
    for (const node of allNodes) {
      if (currentPath.has(node) && node.group !== null) {
        setExpanded(node, true);
      }
    }
    empty.hidden = true;
    list.hidden = false;
  };

  /**
   * Shows the hits, their ancestor path, and their file groups. Ancestors
   * that are no hit themselves are dimmed, so the hits stand out.
   */
  const applySearchFilter = (terms: string[]): void => {
    const hits = new Map<HeadingNode, number[]>();
    for (const node of allNodes) {
      const positions = matchHeading(node, terms);
      if (positions !== null) {
        hits.set(node, positions);
      }
    }
    searchHits = new Set(hits.keys());

    const keep = new Set<HeadingNode>();
    for (const node of hits.keys()) {
      let parent: HeadingNode | null = node;
      while (parent !== null && !keep.has(parent)) {
        keep.add(parent);
        parent = parent.parent;
      }
    }

    for (const node of allNodes) {
      node.item.hidden = !keep.has(node);
      node.item.classList.toggle(
        "heading-tree-context",
        node.heading !== null && keep.has(node) && !hits.has(node)
      );
      markLabel(node, hits.get(node) ?? []);
      if (node.group !== null) {
        setExpanded(node, node.children.some((child) => keep.has(child)));
      }
    }

    const anyVisible = visibleNodes().length > 0;
    empty.hidden = anyVisible;
    list.hidden = !anyVisible;
  };

  applyInitialOpenState();
  updateRovingTabindex();

  search.addEventListener("input", () => {
    const terms = parseQuery(search.value);
    if (terms.length === 0) {
      applyInitialOpenState();
    } else {
      applySearchFilter(terms);
      // The list may still be scrolled to the current heading. Start at the
      // top, so the first hits are in view.
      list.scrollTop = 0;
    }
    updateRovingTabindex();
    // A search that hides the focused node must not leave the focus there.
    const active = document.activeElement;
    const activeNode = active instanceof HTMLElement ? nodeByItem.get(active) : undefined;
    if (activeNode !== undefined && activeNode.item.hidden) {
      search.focus();
    }
  });

  requestAnimationFrame(() => {
    const current = allNodes.find(
      (node) => node.heading !== null && node.heading.id === options.currentHeadingId
    );
    current?.item.scrollIntoView({ block: "nearest" });
  });

  return root;
}

/**
 * Matches the search terms against one heading. Each term must match the
 * heading's own label or the label of an ancestor heading, and at least one
 * term must match the own label. So "labgrid" finds only headings about
 * labgrid, not all their children, while "labgrid review" also finds a
 * "Review" heading below a labgrid heading.
 *
 * Returns the matched indexes in the own label, or null for no hit.
 */
function matchHeading(node: HeadingNode, terms: string[]): number[] | null {
  if (node.heading === null) {
    return null;
  }
  const own = new Set<number>();
  let ownTerms = 0;
  for (const term of terms) {
    const positions = matchTerm(node.text, term);
    if (positions !== null) {
      ownTerms += 1;
      for (const position of positions) {
        own.add(position);
      }
      continue;
    }
    let ancestor = node.parent;
    while (ancestor !== null && ancestor.heading !== null && matchTerm(ancestor.text, term) === null) {
      ancestor = ancestor.parent;
    }
    if (ancestor === null || ancestor.heading === null) {
      return null;
    }
  }
  if (ownTerms === 0) {
    return null;
  }
  return [...own].sort((a, b) => a - b);
}

/** Shows the label text with the matched characters wrapped in <mark>. */
function markLabel(node: HeadingNode, positions: number[]): void {
  if (positions.length === 0) {
    if (node.label.childElementCount > 0) {
      node.label.textContent = node.text;
    }
    return;
  }
  const parts: Node[] = [];
  let index = 0;
  while (index < node.text.length) {
    const matched = positions.includes(index);
    let end = index + 1;
    while (end < node.text.length && positions.includes(end) === matched) {
      end += 1;
    }
    const text = node.text.slice(index, end);
    if (matched) {
      const mark = document.createElement("mark");
      mark.className = "heading-tree-match";
      mark.textContent = text;
      parts.push(mark);
    } else {
      parts.push(document.createTextNode(text));
    }
    index = end;
  }
  node.label.replaceChildren(...parts);
}

function nodeLabel(heading: Heading): string {
  const parts: string[] = [];
  if (heading.todo !== null) {
    parts.push(heading.todo);
  }
  parts.push(heading.title);
  return parts.join(" ");
}

/** The nodes on the path from a file root to the current heading. */
function pathOfCurrent(nodes: HeadingNode[], currentHeadingId: string): Set<HeadingNode> {
  const current = nodes.find(
    (node) => node.heading !== null && node.heading.id === currentHeadingId
  );
  const path = new Set<HeadingNode>();
  let parent: HeadingNode | null = current ?? null;
  while (parent !== null) {
    path.add(parent);
    parent = parent.parent;
  }
  return path;
}
