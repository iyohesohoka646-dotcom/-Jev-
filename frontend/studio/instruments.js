(() => {
  const THRESHOLD_PX = 26;
  const MAX_PULL_PX = 44;
  const svgNamespace = 'http://www.w3.org/2000/svg';
  // Pixel rectangles for the top, upper right, lower right, bottom, lower left,
  // upper left and middle segments of an instrument digit.
  const segmentPaths = ['M0 0h5v1H0z','M4 0h1v5H4z','M4 4h1v5H4z','M0 8h5v1H0z','M0 4h1v5H0z','M0 0h1v5H0z','M0 4h5v1H0z'];
  const litSegments = {'0':'012345','1':'12','2':'01643','3':'01236','4':'5612','5':'05623','6':'054326','7':'012','8':'0123456','9':'012356','-':'6'};
  let onToggle, pullEl, ledRow, homeParent, cabinet, mobileDate, readableDate, lastLabel;
  let activeId = null, startX = 0, startY = 0, moved = false, offAxis = false;

  const glyphsOf = (label) => {
    const parts = /^(\d+)年(\d{1,2})月(\d{1,2})日$/.exec(label);
    if (!parts) return '----.--.--';
    return [parts[1].padStart(4,'0'),parts[2].padStart(2,'0'),parts[3].padStart(2,'0')].join('.');
  };

  const renderDate = (label) => {
    if (!ledRow || lastLabel === label) return;
    lastLabel = label;
    readableDate.textContent = label || '正在读取日期';
    cabinet.setAttribute('aria-label', readableDate.textContent);
    mobileDate.setAttribute('aria-label', readableDate.textContent);
    ledRow.replaceChildren();
    const glyphs = glyphsOf(label);
    let x = (72 - (glyphs.length - 2) * 7 - 6)/2;
    for (const ch of glyphs) {
      const path=document.createElementNS(svgNamespace,'path');
      path.setAttribute('transform',`translate(${x} 3)`);
      path.setAttribute('class',ch==='.'?'studio-px-sep':'studio-px-digit');
      if(ch!=='.')path.dataset.g=ch;
      path.setAttribute('d',ch==='.' ? 'M0 7h2v2H0z' : [...litSegments[ch]].map(segment=>segmentPaths[segment]).join(''));
      ledRow.appendChild(path);
      x+=ch==='.'?3:7;
    }
  };

  const setPullVisual = (dy, dragging) => {
    if (!pullEl) return;
    const scale = pullEl.getBoundingClientRect().width / (pullEl.offsetWidth || 1);
    const clamped = Math.max(0, Math.min(MAX_PULL_PX, dy)) / (scale || 1);
    pullEl.style.setProperty("--pull-px", `${clamped.toFixed(1)}px`);
    pullEl.classList.toggle("is-dragging", Boolean(dragging));
  };

  const fireOnce = () => {
    if (typeof onToggle === "function") onToggle();
  };

  const endPointer = (event) => {
    if (event.pointerId !== activeId) return;
    const dy = event.clientY - startY;
    const dx = event.clientX - startX;
    const tap = !moved && Math.hypot(dx,dy) <= 5;
    const pulled = dy >= THRESHOLD_PX && Math.abs(dx) <= Math.max(12,dy*.65);
    const activate = event.type === 'pointerup' && !offAxis && (tap || pulled);
    activeId = null;
    if (pullEl.hasPointerCapture(event.pointerId)) pullEl.releasePointerCapture(event.pointerId);
    setPullVisual(0, false);
    if (activate) fireOnce();
  };

  const mount = (toggle) => {
    onToggle = toggle;
    const room = document.getElementById("duty-room");
    const cam = room?.querySelector(".room-camera") || room;
    cabinet = document.getElementById("date-inscription");
    mobileDate = document.getElementById('mob-date');
    if (!ledRow) {
      const bezel = document.createElement("div");
      bezel.className = "studio-led-bezel";
      bezel.setAttribute('aria-hidden','true');
      const display = document.createElementNS(svgNamespace,'svg');
      display.setAttribute('viewBox','0 0 72 15');
      ledRow = document.createElementNS(svgNamespace,'g');
      ledRow.id='calendar-segments';
      display.append(ledRow);bezel.append(display);
      readableDate=document.createElement('span');readableDate.className='device-readable';
      cabinet.append(bezel,readableDate);
      const mobileBezel=bezel.cloneNode(false);
      const mirror=display.cloneNode(false),use=document.createElementNS(svgNamespace,'use');
      use.setAttribute('href','#calendar-segments');
      mirror.append(use);mobileBezel.append(mirror);mobileDate.replaceChildren(mobileBezel);
      renderDate("");
    }
    if (cam && !pullEl) {
      homeParent = cam;
      pullEl = document.getElementById('zoom-toggle');
      pullEl.innerHTML = '<span class="studio-pull-grommet"></span><span class="studio-pull-cord"></span><span class="studio-pull-handle"></span>';
      pullEl.addEventListener("pointerdown", (e) => {
        if (activeId !== null) { if(e.pointerId !== activeId) offAxis = true; return; }
        if (!e.isPrimary || e.button !== 0) return;
        e.stopPropagation();
        activeId = e.pointerId;
        startX = e.clientX;
        startY = e.clientY;
        moved = false; offAxis = false;
        pullEl.setPointerCapture(e.pointerId);
        setPullVisual(0, true);
      });
      pullEl.addEventListener("click", (e) => {
        e.stopPropagation();
        // Native keyboard and assistive activation have no pointer click count.
        if (e.detail === 0) fireOnce();
      });
      pullEl.addEventListener("keydown", (e) => {
        if (e.repeat && (e.key === 'Enter' || e.key === ' ')) e.preventDefault();
      });
      pullEl.addEventListener("pointermove", (e) => {
        if (activeId === null || e.pointerId !== activeId) return;
        const dx = e.clientX - startX;
        const dy = e.clientY - startY;
        if (Math.hypot(dx,dy)>5) moved=true;
        if (Math.abs(dx) > 14 && Math.abs(dx) > Math.max(0,dy)) {
          offAxis = true;
          setPullVisual(0, false);
          return;
        }
        setPullVisual(dy, true);
      }, { passive: true });
      for (const event of ['pointerup','pointercancel','lostpointercapture']) pullEl.addEventListener(event,endPointer);
    }
    return window.StudioInstruments;
  };

  const sync = (zoomed, mobileNear) => {
    const mobileLayout=window.matchMedia('(max-width:600px) and (orientation:portrait)').matches;
    cabinet.setAttribute('aria-hidden',String(mobileLayout));
    mobileDate.setAttribute('aria-hidden',String(!mobileLayout));
    const mob = document.querySelector("#mobile-monitor .crt-rail");
    if (pullEl && homeParent) {
      const target = mobileNear && mob ? mob : homeParent;
      if (pullEl.parentNode !== target) {
        const hadFocus = document.activeElement === pullEl;
        target.appendChild(pullEl);
        if(hadFocus) pullEl.focus({preventScroll:true});
      }
      pullEl.classList.toggle("is-mobile-slot", Boolean(mobileNear && mob));
      pullEl.setAttribute('aria-pressed',String(zoomed));
      pullEl.setAttribute('aria-label', zoomed?'拉绳返回全景':'拉绳查看中央屏');
    }
  };

  window.StudioInstruments = { mount, sync, setDate: renderDate };
})();
