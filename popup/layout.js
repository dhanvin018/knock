// Pure geometry, in device-independent pixels, so it can be tested without a screen.
export const POPUP_WIDTH = 446;
const MIN_POPUP_HEIGHT = 80;
const MAX_SCREEN_SHARE = 0.6;
const GAP = 8;
const STRIP_WIDTH = 216;
const STRIP_MIN_WIDTH = 96;
const STRIP_INSET = 3;

export const PEEK = { width: 101, height: 79 }; // small, because he can pop up often

const right = (rect) => rect.x + rect.width;
const bottom = (rect) => rect.y + rect.height;

/**
 * Where Tapper stands: the free part of a bottom taskbar, just right of Widgets.
 * Returns null when there is no taskbar information or not enough room.
 */
export function stripBounds({ screen, taskbar }) {
  if (!taskbar?.bar || !taskbar.widgets) return null;
  const { bar, widgets, buttons } = taskbar;
  const atBottom = bar.width > bar.height && Math.abs(bottom(bar) - bottom(screen)) <= 2;
  if (!atBottom) return null;

  const start = right(widgets) + GAP / 2;
  // Only buttons right of Widgets matter; tolerate a pixel or two of rounding.
  const next = Math.min(right(bar), ...buttons.filter((b) => b.x >= right(widgets) - 2).map((b) => b.x));
  const width = Math.min(STRIP_WIDTH, next - GAP / 2 - start);
  if (width < STRIP_MIN_WIDTH) return null;
  return round({ x: start, y: bar.y + STRIP_INSET, width, height: bar.height - 2 * STRIP_INSET });
}

/** Tapper popping up: just above the taskbar, directly over the spot he shrinks into. */
export function peekBounds({ workArea, strip }) {
  return round({ x: strip?.x ?? workArea.x + GAP, y: bottom(workArea) - PEEK.height, ...PEEK });
}

/** Bottom left, above the taskbar and lined up with Tapper. Grows upward. */
export function popupBounds({ workArea, strip, contentHeight }) {
  const height = Math.min(Math.max(contentHeight, MIN_POPUP_HEIGHT), workArea.height * MAX_SCREEN_SHARE);
  return round({
    x: strip?.x ?? workArea.x + GAP,
    y: bottom(workArea) - GAP - height,
    width: Math.min(POPUP_WIDTH, workArea.width - 2 * GAP),
    height,
  });
}

function round({ x, y, width, height }) {
  return { x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height) };
}
