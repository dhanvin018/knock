// Which window is on screen. Pure, so the privacy rule can be tested:
// only a click ever leads to 'open', the one mode that shows what Claude is doing.
//
//   resting  Tapper stands on the taskbar, always
//   peek     something needs you: Tapper pops up above the taskbar and knocks
//   open     the panel with sessions and requests is visible
export function nextMode(mode, event) {
  switch (event) {
    case 'arrived':
      return mode === 'open' ? 'open' : 'peek';
    case 'peek-over':
    case 'answered':
      return mode === 'peek' ? 'resting' : mode;
    case 'toggle':
      return mode === 'open' ? 'resting' : 'open';
    default:
      throw new Error(`Unknown event: ${event}`);
  }
}

/** Full-screen apps, such as a video or a presentation, are never covered. */
export function windowsFor({ mode, fitsOnTaskbar, waiting, fullScreen }) {
  if (mode === 'open') return fitsOnTaskbar ? ['popup', 'strip'] : ['popup'];
  if (fullScreen) return [];
  if (mode === 'peek') return ['peek'];
  if (fitsOnTaskbar) return ['strip'];
  // Above the taskbar he covers other windows, so there he only stays if you are needed.
  return waiting ? ['peek'] : [];
}
