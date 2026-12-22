import {
  FEED_VIEW_STATE_CHANGE_EVENT,
  buildPatchNavigationHref,
  buildPatchNavigationHrefFromSearch,
  type FeedFilterState,
} from "@/lib/feedViewSync";
import { isThemeMode, setThemeMode } from "./theme";

function syncVersionMenuLinks(state?: FeedFilterState): void {
  const menu = document.getElementById("version-menu");
  if (!menu) return;
  const links = menu.querySelectorAll<HTMLAnchorElement>(
    "a[data-patch-base-href]",
  );
  links.forEach((link) => {
    const baseHref = link.getAttribute("data-patch-base-href");
    if (!baseHref) return;
    const nextHref = state
      ? buildPatchNavigationHref(baseHref, state)
      : buildPatchNavigationHrefFromSearch(baseHref, window.location.search);
    if (link.getAttribute("href") !== nextHref) {
      link.setAttribute("href", nextHref);
    }
  });
}

function closeThemeDrawer(
  { restoreFocus = false }: { restoreFocus?: boolean } = {},
): void {
  const drawer = document.getElementById("theme-drawer");
  const trigger = document.getElementById("theme-toggle-btn");
  if (!drawer || !trigger) return;
  if (drawer.getAttribute("data-open") === "true") {
    const active = document.activeElement;
    const focusWithin =
      active !== null && (drawer.contains(active) || active === trigger);
    if (restoreFocus && focusWithin) {
      trigger.focus();
    }
    drawer.setAttribute("data-open", "false");
    drawer.inert = true;
    trigger.setAttribute("aria-expanded", "false");
  }
}

function closeVersionMenu(
  { restoreFocus = false }: { restoreFocus?: boolean } = {},
): void {
  const menu = document.getElementById("version-menu");
  const btn = document.getElementById("version-toggle-btn");
  if (!menu || !btn) return;
  if (!menu.classList.contains("hidden")) {
    const active = document.activeElement;
    const focusWithin =
      active !== null && (menu.contains(active) || active === btn);
    if (restoreFocus && focusWithin) {
      btn.focus();
    }
    menu.classList.add("hidden");
    btn.setAttribute("aria-expanded", "false");
  }
}

export function closeHeaderMenus(): void {
  closeThemeDrawer({ restoreFocus: false });
  closeVersionMenu({ restoreFocus: false });
}

function toggleVersionMenu(): void {
  const menu = document.getElementById("version-menu");
  const btn = document.getElementById("version-toggle-btn");
  if (!menu || !btn) return;
  const willOpen = menu.classList.contains("hidden");
  if (willOpen) {
    closeThemeDrawer({ restoreFocus: false });
    syncVersionMenuLinks();
  }
  menu.classList.toggle("hidden", !willOpen);
  btn.setAttribute("aria-expanded", willOpen ? "true" : "false");
}

function toggleThemeDrawer(): void {
  const drawer = document.getElementById("theme-drawer");
  const trigger = document.getElementById("theme-toggle-btn");
  if (!drawer || !trigger) return;
  const nextOpen = drawer.getAttribute("data-open") !== "true";
  if (nextOpen) closeVersionMenu({ restoreFocus: false });
  drawer.setAttribute("data-open", nextOpen ? "true" : "false");
  drawer.inert = !nextOpen;
  trigger.setAttribute("aria-expanded", nextOpen ? "true" : "false");
}

export function initHeaderMenus(): void {
  syncVersionMenuLinks();
  window.addEventListener(FEED_VIEW_STATE_CHANGE_EVENT, (event) => {
    const detail = (event as CustomEvent<FeedFilterState>).detail;
    syncVersionMenuLinks(detail);
  });

  document
    .getElementById("version-toggle-btn")
    ?.addEventListener("click", toggleVersionMenu);
  document
    .getElementById("theme-toggle-btn")
    ?.addEventListener("click", toggleThemeDrawer);

  document
    .querySelectorAll<HTMLElement>("[data-theme-mode]")
    .forEach(function (btn) {
      btn.addEventListener("click", function () {
        const mode = btn.getAttribute("data-theme-mode");
        if (isThemeMode(mode)) setThemeMode(mode);
      });
    });

  document.addEventListener("keydown", function (e) {
    if (e.key === "Escape") {
      closeThemeDrawer({ restoreFocus: true });
      closeVersionMenu({ restoreFocus: true });
    }
  });

  // Version menu (ARIA menu pattern): ArrowUp/Down/Home/End roving focus
  document.addEventListener("keydown", function (e) {
    const menu = document.getElementById("version-menu");
    const toggle = document.getElementById("version-toggle-btn");
    if (!menu || !toggle) return;
    const items = Array.from(
      menu.querySelectorAll<HTMLElement>('[role="menuitem"]'),
    );
    if (items.length === 0) return;

    if (
      document.activeElement === toggle &&
      (e.key === "ArrowDown" || e.key === "ArrowUp")
    ) {
      e.preventDefault();
      if (menu.classList.contains("hidden")) toggleVersionMenu();
      items[e.key === "ArrowDown" ? 0 : items.length - 1].focus();
      return;
    }

    if (!menu.contains(document.activeElement)) return;
    const currentIndex = items.indexOf(
      document.activeElement as HTMLElement,
    );
    if (currentIndex === -1) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      items[(currentIndex + 1) % items.length].focus();
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      items[(currentIndex - 1 + items.length) % items.length].focus();
    } else if (e.key === "Home") {
      e.preventDefault();
      items[0].focus();
    } else if (e.key === "End") {
      e.preventDefault();
      items[items.length - 1].focus();
    }
  });

  document.addEventListener("pointerdown", function (e) {
    const themeWrap = document.getElementById("theme-control-wrap");
    if (
      themeWrap &&
      e.target instanceof Node &&
      !themeWrap.contains(e.target)
    )
      closeThemeDrawer({ restoreFocus: false });
    const verWrap = document.getElementById("version-control-wrap");
    if (verWrap && e.target instanceof Node && !verWrap.contains(e.target))
      closeVersionMenu({ restoreFocus: false });
  });
  document.addEventListener("focusin", function (e) {
    const themeWrap = document.getElementById("theme-control-wrap");
    if (
      themeWrap &&
      e.target instanceof Node &&
      !themeWrap.contains(e.target)
    )
      closeThemeDrawer({ restoreFocus: false });
    const verWrap = document.getElementById("version-control-wrap");
    if (verWrap && e.target instanceof Node && !verWrap.contains(e.target))
      closeVersionMenu({ restoreFocus: false });
  });
  window.addEventListener("blur", function () {
    closeThemeDrawer({ restoreFocus: false });
    closeVersionMenu({ restoreFocus: false });
  });
}
