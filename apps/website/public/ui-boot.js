// Dashboard and invite screens use Pagewell's dark UI system: paint the shell
// colour before the first frame so the marketing ground never flashes. The
// Hanken Grotesk preload in index.html already covers both systems.
(() => {
  try {
    const path = window.location.pathname;
    const isDashboard = path === "/dashboard" || path.startsWith("/dashboard/");
    const isJoin = path === "/join" || path.startsWith("/join/");
    if (!isDashboard && !isJoin) return;
    document.documentElement.dataset.ui = "dark";
  } catch {}
})();
