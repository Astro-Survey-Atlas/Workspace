interface HelpEntry {
  button: HTMLButtonElement;
  tooltip: HTMLElement;
}

/** Add dismissal and touch support to the existing body-portalled status help. */
export function setupHudHelp(): void {
  const entries = new Map<HTMLButtonElement, HelpEntry>();
  let pinned: HelpEntry | null = null;

  const position = ({ button, tooltip }: HelpEntry): void => {
    const viewport = window.visualViewport;
    const padding = 12;
    const leftEdge = (viewport?.offsetLeft ?? 0) + padding;
    const topEdge = (viewport?.offsetTop ?? 0) + padding;
    const width = viewport?.width ?? window.innerWidth;
    const height = viewport?.height ?? window.innerHeight;
    // The existing tooltip is fixed on body, outside scroll-panel clipping.
    tooltip.style.width = `${Math.max(1, Math.min(360, width - padding * 2))}px`;
    tooltip.style.maxWidth = `${Math.max(1, width - padding * 2)}px`;
    tooltip.style.maxHeight = `${Math.max(1, height - padding * 2)}px`;
    tooltip.style.overflowY = "auto";
    tooltip.style.overflowWrap = "anywhere";
    tooltip.style.boxSizing = "border-box";
    const anchor = button.getBoundingClientRect();
    const bounds = tooltip.getBoundingClientRect();
    const rightEdge = leftEdge + width - padding * 2;
    const bottomEdge = topEdge + height - padding * 2;
    const below = anchor.bottom + 8;
    tooltip.style.left = `${Math.max(leftEdge, Math.min(anchor.left, rightEdge - bounds.width))}px`;
    tooltip.style.top = `${Math.max(topEdge, Math.min(
      below + bounds.height <= bottomEdge ? below : anchor.top - bounds.height - 8,
      bottomEdge - bounds.height,
    ))}px`;
  };

  const close = (entry: HelpEntry): void => {
    entry.tooltip.classList.remove("is-visible");
    entry.tooltip.setAttribute("aria-hidden", "true");
    entry.button.setAttribute("aria-expanded", "false");
    if (pinned === entry) pinned = null;
  };

  const closeAll = (except?: HelpEntry): void => {
    entries.forEach((entry) => { if (entry !== except) close(entry); });
  };

  const register = (button: HTMLButtonElement): void => {
    if (entries.has(button)) return;
    const id = button.getAttribute("aria-describedby");
    const tooltip = id ? document.getElementById(id) : null;
    if (!tooltip?.classList.contains("status-help-tooltip")) return;
    const entry = { button, tooltip };
    entries.set(button, entry);
    button.setAttribute("aria-controls", tooltip.id);
    button.setAttribute("aria-expanded", "false");

    const syncOpen = (): void => {
      closeAll(entry);
      button.setAttribute("aria-expanded", "true");
      position(entry);
    };
    // These run after setupStatusHelp's existing hover/focus handlers.
    button.addEventListener("pointerenter", syncOpen);
    button.addEventListener("focus", syncOpen);
    let closeTimer: number | undefined;
    const cancelClose = (): void => { window.clearTimeout(closeTimer); };
    const deferClose = (): void => {
      cancelClose();
      closeTimer = window.setTimeout(() => {
        if (pinned !== entry && !button.matches(":focus, :hover") && !tooltip.matches(":hover")) close(entry);
      }, 160);
    };
    button.addEventListener("pointerenter", cancelClose);
    // Override the original immediate dismissal so users can move into a long
    // explanation and scroll it without keeping a pointer over the tiny icon.
    button.addEventListener("pointerleave", (event) => {
      event.stopImmediatePropagation();
      deferClose();
    }, true);
    button.addEventListener("blur", (event) => {
      event.stopImmediatePropagation();
      deferClose();
    }, true);
    tooltip.addEventListener("pointerenter", cancelClose);
    tooltip.addEventListener("pointerleave", deferClose);
    button.addEventListener("click", () => {
      if (pinned === entry) {
        close(entry);
        return;
      }
      button.focus({ preventScroll: true });
      closeAll(entry);
      pinned = entry;
      tooltip.classList.add("is-visible");
      tooltip.setAttribute("aria-hidden", "false");
      button.setAttribute("aria-expanded", "true");
      position(entry);
    });
  };

  const registerAll = (): void => {
    entries.forEach((entry, button) => {
      if (!button.isConnected) {
        close(entry);
        entry.tooltip.remove();
        entries.delete(button);
      }
    });
    document.querySelectorAll<HTMLButtonElement>(".status-help").forEach(register);
  };
  registerAll();
  // The original observer registers/portals newly rendered help first.
  new MutationObserver(registerAll).observe(document.body, { childList: true, subtree: true });

  document.addEventListener("pointerdown", (event) => {
    if (!(event.target instanceof Node)) return;
    const target = event.target;
    entries.forEach((entry) => {
      if (!entry.button.contains(target) && !entry.tooltip.contains(target)) close(entry);
    });
  }, true);
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || ![...entries.values()].some(({ tooltip }) => tooltip.classList.contains("is-visible"))) return;
    closeAll();
    event.preventDefault();
    // Dismissing help must not also exit the current scene or close a dialog.
    event.stopImmediatePropagation();
  }, true);

  const reposition = (): void => {
    entries.forEach((entry) => {
      if (!entry.tooltip.classList.contains("is-visible")) return;
      if (!entry.button.getClientRects().length) close(entry);
      else position(entry);
    });
  };
  window.addEventListener("resize", reposition);
  window.addEventListener("scroll", reposition, true);
  window.visualViewport?.addEventListener("resize", reposition);
  window.visualViewport?.addEventListener("scroll", reposition);
}
