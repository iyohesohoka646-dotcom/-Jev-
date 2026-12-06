// fitMap() - 观测可见 .map-canvas-wrap，按比例裁切 #atlas-svg viewBox（地形图 1586x992，可玩陆地约 x90..1486, y158..670）
(() => {
  const MAP_W = 1586;
  const MAP_H = 992;
  const PLAY_MIN_X = 90;
  const PLAY_MAX_X = 1486;
  const PLAY_MIN_Y = 158;
  const PLAY_MAX_Y = 670;
  const PLAY_CENTER_X = (PLAY_MIN_X + PLAY_MAX_X) / 2; // 788
  const PLAY_CENTER_Y = (PLAY_MIN_Y + PLAY_MAX_Y) / 2; // 414

  let rafId = 0;

  function applyViewBox(wrap) {
    const svg = wrap ? wrap.querySelector("#atlas-svg") : document.getElementById("atlas-svg");
    const targetWrap = wrap || (svg && svg.closest(".map-canvas-wrap"));
    if (!svg || !targetWrap) return;

    const rect = targetWrap.getBoundingClientRect();
    const cw = Math.max(1, Math.round(rect.width));
    const ch = Math.max(1, Math.round(rect.height));
    if (cw <= 2 || ch <= 2) return;

    const aspect = cw / ch;

    // 保证可玩陆地完整纳入视野，同时按容器宽高比做水平裁切、不拉宽岛屿
    const minNeededH = (PLAY_MAX_Y - PLAY_MIN_Y) * 1.18;
    const minNeededW = (PLAY_MAX_X - PLAY_MIN_X) * 1.04;

    let vbH = Math.min(MAP_H, Math.max(minNeededH, PLAY_MAX_Y * 1.12));
    let vbW = vbH * aspect;

    if (vbW < minNeededW) {
      vbW = Math.min(MAP_W, minNeededW);
      vbH = vbW / aspect;
    }

    if (vbW > MAP_W) {
      vbW = MAP_W;
      vbH = Math.min(MAP_H, vbW / aspect);
    }

    // A tall screen may show additional sea above or below the source raster.
    // Preserve the full country width and its native aspect in that case.
    vbW=Math.max(minNeededW,vbW);
    vbH=vbW/aspect;

    let x = PLAY_CENTER_X - vbW / 2;
    let y = PLAY_CENTER_Y - vbH / 2 - 24;

    if (x < 0) x = 0;
    if (x + vbW > MAP_W) x = Math.max(0, MAP_W - vbW);
    y = Math.min(y,PLAY_MIN_Y-3);
    if(y+vbH<PLAY_MAX_Y+3)y=PLAY_MAX_Y+3-vbH;
    if(vbH<=MAP_H)y=Math.max(0, Math.min(MAP_H-vbH,y));

    const nextVB = `${x.toFixed(1)} ${y.toFixed(1)} ${vbW.toFixed(1)} ${vbH.toFixed(1)}`;
    if (svg.getAttribute("viewBox") !== nextVB) {
      svg.setAttribute("viewBox", nextVB);
    }
    svg.setAttribute("preserveAspectRatio", "xMidYMid meet");
  }

  function fitMap() {
    if (rafId) cancelAnimationFrame(rafId);
    rafId = requestAnimationFrame(() => {
      rafId = 0;
      const wraps = Array.from(document.querySelectorAll(".map-canvas-wrap"));
      for (const w of wraps) {
        const style = getComputedStyle(w);
        const r = w.getBoundingClientRect();
        if (style.display !== "none" && style.visibility !== "hidden" && r.width > 0 && r.height > 0) {
          applyViewBox(w);
        }
      }
    });
  }

  window.fitMap = fitMap;

  if (typeof ResizeObserver !== "undefined") {
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const el = entry.target;
        const r = entry.contentRect;
        if (r.width > 0 && r.height > 0 && getComputedStyle(el).display !== "none") {
          applyViewBox(el);
        }
      }
    });

    const observeAll = () => {
      document.querySelectorAll(".map-canvas-wrap").forEach((el) => ro.observe(el));
    };

    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", () => {
        observeAll();
        fitMap();
      }, { once: true });
    } else {
      observeAll();
      fitMap();
    }
  }

  window.addEventListener("resize", fitMap, { passive: true });
})();
