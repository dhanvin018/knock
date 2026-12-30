// Which window is on screen. Pure, so the privacy rule can be tested:
// only a click ever leads to 'open', the one mode that shows what Claude asked.
//
//   hidden   nothing is waiting
//   peek     Tapper pops up above the taskbar and knocks
//   resting  Tapper waits on the taskbar
//   open     the requests and their buttons are visible
export function nextMode(mode, event) {
  switch (event) {
    case 'empty':
      return 'hidden';
    case 'arrived':
      return mode === 'open' ? 'open' : 'peek';
    case 'peek-over':
      return mode === 'peek' ? 'resting' : mode;
    case 'toggle':
      if (mode === 'hidden') return 'hidden';
      return mode === 'open' ? 'resting' : 'open';
    default:
      throw new Error(`Unknown event: ${event}`);
  }
}
