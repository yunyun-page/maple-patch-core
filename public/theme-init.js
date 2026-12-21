(function () {
  try {
    var raw = localStorage.getItem("maple_patch_theme_mode_v1");
    var mode = raw === "dark" || raw === "light" ? raw : "system";
    var isDark =
      mode === "dark" ||
      (mode === "system" &&
        window.matchMedia("(prefers-color-scheme: dark)").matches);
    if (isDark) {
      document.documentElement.classList.add("dark");
    } else {
      document.documentElement.classList.remove("dark");
    }
    var tc = document.getElementById("meta-theme-color");
    if (tc) tc.setAttribute("content", isDark ? "#11141c" : "#f7f5f2");
  } catch (e) {}
})();
