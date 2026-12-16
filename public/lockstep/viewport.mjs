// Fit the original stage to both available dimensions. This changes only CSS;
// the movie's logical size, input coordinates and deterministic clock stay intact.
export function fitStage({width, height, aspect = 11 / 8}) {
  if (![width, height, aspect].every(Number.isFinite) || width <= 0 || height <= 0 || aspect <= 0)
    throw new RangeError('Invalid stage bounds');
  const fittedWidth = Math.min(width, height * aspect);
  return {width: fittedWidth, height: fittedWidth / aspect};
}

export function installGameViewport(stage) {
  const view = stage.parentElement;
  let aspect = 11 / 8;
  let scheduled = 0;
  function resize() {
    scheduled = 0;
    const child = stage.querySelector('iframe,canvas,ruffle-player');
    const ratio = child?.style.aspectRatio?.split('/').map(Number);
    if (ratio?.length === 2 && ratio.every(n => Number.isFinite(n) && n > 0)) aspect = ratio[0] / ratio[1];
    else if (child?.tagName === 'CANVAS' && child.width > 0 && child.height > 0) aspect = child.width / child.height;
    const viewport = window.visualViewport;
    const bottom = (viewport?.height ?? innerHeight) + (viewport?.offsetTop ?? 0);
    const main = view.closest('main') ?? document.body;
    const bottomPadding = Math.max(12, parseFloat(getComputedStyle(main).paddingBottom) || 0);
    const available = Math.max(120, bottom - view.getBoundingClientRect().top - bottomPadding - 6);
    const maximum = fitStage({width: 100_000, height: available, aspect});
    view.style.setProperty('--match-aspect', String(aspect));
    view.style.setProperty('--match-height', available + 'px');
    view.style.setProperty('--match-max-width', (maximum.width + 6) + 'px');
  }
  function schedule() { scheduled ||= requestAnimationFrame(resize); }
  const observer = new MutationObserver(schedule);
  observer.observe(stage, {childList: true, subtree: true, attributes: true, attributeFilter: ['style','width','height']});
  const header = document.querySelector('main > header');
  const sizes = new ResizeObserver(schedule);
  if (header) sizes.observe(header);
  window.addEventListener('resize', schedule);
  window.visualViewport?.addEventListener('resize', schedule);
  resize();
  return () => {
    observer.disconnect(); sizes.disconnect(); cancelAnimationFrame(scheduled);
    window.removeEventListener('resize', schedule);
    window.visualViewport?.removeEventListener('resize', schedule);
  };
}
