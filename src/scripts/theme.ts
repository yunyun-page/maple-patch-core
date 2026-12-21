import { showToast } from "./toast";

export const THEME_MODE_STORAGE_KEY = "maple_patch_theme_mode_v1";

export type ThemeMode = "system" | "dark" | "light";

const THEME_MODE_LABELS: Record<ThemeMode, string> = {
  system: "시스템 테마",
  dark: "다크 테마",
  light: "화이트 테마",
};

const darkMq =
  typeof window !== "undefined"
    ? window.matchMedia("(prefers-color-scheme: dark)")
    : null;

export function getThemeMode(): ThemeMode {
  try {
    const raw = localStorage.getItem(THEME_MODE_STORAGE_KEY);
    return raw === "dark" || raw === "light" ? raw : "system";
  } catch {
    return "system";
  }
}

export function isThemeMode(value: string | null): value is ThemeMode {
  return value === "system" || value === "dark" || value === "light";
}

function isDarkForMode(mode: ThemeMode): boolean {
  return mode === "dark" || (mode === "system" && darkMq !== null && darkMq.matches);
}

export function applyThemeMode(mode: ThemeMode, notify = false): void {
  const isDark = isDarkForMode(mode);
  if (isDark) {
    document.documentElement.classList.add("dark");
  } else {
    document.documentElement.classList.remove("dark");
  }
  const tc = document.getElementById("meta-theme-color");
  if (tc) tc.setAttribute("content", isDark ? "#0E0E0E" : "#FFF4E0");

  document
    .querySelectorAll<HTMLElement>("[data-theme-mode]")
    .forEach(function (b) {
      const active = b.getAttribute("data-theme-mode") === mode;
      b.classList.toggle("drawer-on", active);
      b.classList.toggle("drawer-off", !active);
      b.setAttribute("aria-pressed", active ? "true" : "false");
    });

  const dot = document.getElementById("manual-theme-dot");
  if (dot) dot.classList.toggle("hidden", mode === "system");

  if (notify) {
    showToast(THEME_MODE_LABELS[mode] + "로 전환했습니다");
  }
}

export function setThemeMode(mode: ThemeMode): void {
  try {
    localStorage.setItem(THEME_MODE_STORAGE_KEY, mode);
  } catch {
    // 저장 실패(사생활 모드 등)에도 화면 테마는 적용합니다.
  }
  applyThemeMode(mode, true);
}

export function initTheme(): void {
  applyThemeMode(getThemeMode(), false);
  if (darkMq && typeof darkMq.addEventListener === "function") {
    darkMq.addEventListener("change", function () {
      if (getThemeMode() === "system") applyThemeMode("system", false);
    });
  }
}
