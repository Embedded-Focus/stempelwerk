export interface HelpDialogEntry {
  keys: string;
  description: string;
}

export interface HelpDialogSection {
  heading: string;
  entries: HelpDialogEntry[];
}

/**
 * The shortcut lists shown in the help dialog. Tests read this list, so a
 * removed or renamed shortcut fails a test instead of silently disappearing.
 */
export const sections: HelpDialogSection[] = [
  {
    heading: "Calendar",
    entries: [
      { keys: "t", description: "Jump to today" },
      { keys: "n", description: "Next period" },
      { keys: "p", description: "Previous period" },
      { keys: "d", description: "Day view" },
      { keys: "w", description: "Week view" },
      { keys: "c", description: "Jump into the editable clocks" },
      { keys: "r", description: "Reload the calendar files" },
      { keys: "Arrow keys or h/j/k/l", description: "Move between editable clocks" },
      { keys: "Home / End", description: "Move to the first or last editable clock" },
      { keys: "Tab", description: "Enter or leave the editable clock group" },
      { keys: "Enter or Space", description: "Open the focused entry" },
      { keys: "Shift+Arrow", description: "Move the focused entry by 15 minutes" },
      { keys: "Alt+Shift+Up / Alt+Shift+Down", description: "Change the length of the focused entry" },
      { keys: "+", description: "Append 30 min after the focused entry, in the next free gap" }
    ]
  },
  {
    heading: "Edit entry dialog",
    entries: [
      { keys: "Alt+R", description: "Rename" },
      { keys: "Alt+H", description: "Change heading" },
      { keys: "Alt+S", description: "Split" },
      { keys: "Alt+A", description: "Append 30 min" },
      { keys: "/", description: "Search headings, in change heading mode" },
      { keys: "Ctrl+Enter", description: "Save" },
      { keys: "Escape", description: "Leave the active mode, then close the dialog" }
    ]
  },
  {
    heading: "Heading tree",
    entries: [
      { keys: "ArrowDown or Enter", description: "Move from the search field to the first hit" },
      { keys: "ArrowUp / ArrowDown", description: "Move between headings" },
      { keys: "ArrowRight / ArrowLeft", description: "Open or close a heading with children" },
      { keys: "Enter", description: "Select the focused heading, press again to save" },
      { keys: "ArrowUp on the top heading", description: "Go back to the search field" }
    ]
  }
];

/**
 * Open a native read-only dialog that lists the keyboard shortcuts.
 * The focus returns to the element that was focused before the dialog opened.
 */
export function openHelpDialog(): void {
  const returnFocusTo = document.activeElement;

  const dialog = document.createElement("dialog");
  dialog.className = "help-dialog";

  const heading = document.createElement("h2");
  heading.className = "help-dialog-heading";
  heading.textContent = "Keyboard shortcuts";
  dialog.append(heading);

  for (const section of sections) {
    const sectionHeading = document.createElement("h3");
    sectionHeading.className = "help-dialog-section-heading";
    sectionHeading.textContent = section.heading;

    const list = document.createElement("dl");
    list.className = "help-dialog-list";
    for (const entry of section.entries) {
      const term = document.createElement("dt");
      term.className = "help-dialog-keys";
      term.textContent = entry.keys;
      const description = document.createElement("dd");
      description.className = "help-dialog-description";
      description.textContent = entry.description;
      list.append(term, description);
    }

    dialog.append(sectionHeading, list);
  }

  const buttonRow = document.createElement("div");
  buttonRow.className = "help-dialog-buttons";
  const closeButton = document.createElement("button");
  closeButton.type = "button";
  closeButton.className = "help-dialog-button";
  closeButton.textContent = "Close";
  closeButton.addEventListener("click", () => {
    dialog.close();
  });
  buttonRow.append(closeButton);
  dialog.append(buttonRow);

  // Native dialogs close on Escape via a cancel event; the close handler removes it.
  dialog.addEventListener("close", () => {
    dialog.remove();
    if (returnFocusTo instanceof HTMLElement && returnFocusTo.isConnected) {
      returnFocusTo.focus();
    }
  });

  document.body.append(dialog);
  dialog.showModal();
  closeButton.focus();
}
