const RETRY_MS = 1500;
const CLICK_GUARD_MS = 600;

// Keep the token across reloads of this tab, but take it out of the address bar.
if (location.hash.length > 1) {
  sessionStorage.setItem('token', location.hash.slice(1));
  history.replaceState(null, '', location.pathname + location.search);
}
// Desktop views. 'popup' shows the requests. 'peek' and 'strip' are only Tapper, who must
// not give away what Claude is asking, so they never put it in the page at all.
const view = ['popup', 'peek', 'strip'].find((name) => new URLSearchParams(location.search).has(name));
if (view) document.documentElement.classList.add(view);
const showsRequests = view !== 'peek' && view !== 'strip';
const headers = { Authorization: `Bearer ${sessionStorage.getItem('token') ?? ''}` };

const statusLine = document.querySelector('#status');
const container = document.querySelector('#requests');
const template = document.querySelector('#card');
const tapper = document.querySelector('#tapper');
const cards = new Map();
let guardUntil = 0;

/** Show characters that could disguise a command, such as right-to-left overrides. */
function reveal(text) {
  return text.replace(
    /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g,
    (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`,
  );
}

function createCard(request) {
  const card = template.content.firstElementChild.cloneNode(true);
  card.querySelector('h2').textContent = reveal(request.tool);
  card.querySelector('.cwd').textContent = reveal(request.cwd);

  // Every field is shown, so nothing is approved unseen. textContent, never innerHTML.
  const fields = card.querySelector('dl');
  for (const [name, value] of Object.entries(request.input)) {
    const term = document.createElement('dt');
    const detail = document.createElement('dd');
    term.textContent = reveal(name);
    detail.textContent = reveal(typeof value === 'string' ? value : JSON.stringify(value, null, 2));
    fields.append(term, detail);
  }

  for (const button of card.querySelectorAll('button')) {
    button.addEventListener('click', (event) => {
      // Cards just moved, or the popup just opened: this click may be meant for something else.
      if (event.timeStamp >= guardUntil) decide(request.id, button.dataset.behavior, card);
    });
  }
  return card;
}

async function decide(id, behavior, card) {
  const buttons = card.querySelectorAll('button');
  const error = card.querySelector('.error');
  buttons.forEach((button) => (button.disabled = true));
  error.hidden = true;
  try {
    const response = await fetch(`/api/requests/${id}/decision`, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ behavior }),
    });
    // 409 means it is no longer waiting; the stream removes the card.
    if (!response.ok && response.status !== 409) throw new Error(`HTTP ${response.status}`);
  } catch {
    error.textContent = 'Your answer did not get through. Try again, or answer in the terminal.';
    error.hidden = false;
    buttons.forEach((button) => (button.disabled = false));
  }
}

/**
 * Ignore clicks until the new layout has been on screen for a moment. Counting starts
 * when it is painted, not when the data arrives: a window that is just opening, or a
 * background tab, can take much longer than the guard to show anything.
 */
function guardClicks() {
  guardUntil = Infinity;
  requestAnimationFrame(() =>
    requestAnimationFrame(() => {
      guardUntil = performance.now() + CLICK_GUARD_MS;
    }),
  );
}

/** Restart the animation, so every new request gets its own knock. */
function knock() {
  document.documentElement.classList.remove('collapsing');
  tapper.classList.remove('knocking');
  tapper.getBoundingClientRect(); // makes the browser notice the class was gone
  tapper.classList.add('knocking');
}

function render(requests) {
  const ids = new Set(requests.map((request) => request.id));
  for (const [id, card] of cards) {
    if (ids.has(id)) continue;
    card.remove();
    cards.delete(id);
    guardClicks();
  }
  for (const request of requests) {
    if (cards.has(request.id)) continue;
    const card = showsRequests ? createCard(request) : document.createElement('i');
    cards.set(request.id, card);
    if (showsRequests) container.append(card);
    // The popup grows upward, putting this card's buttons where the last one's were.
    guardClicks();
    knock();
  }
  const count = requests.length;
  document.title = count ? `(${count}) Knock` : 'Knock';
  statusLine.textContent = count ? `${count} waiting for you` : 'Nothing waiting';
}

addEventListener('knock-opened', guardClicks);
if (window.knockDesktop) {
  // mouseup, not click: Tapper's windows can't take focus, and Windows drops the mousedown
  // on such windows, so the browser never reports a click.
  if (!showsRequests) {
    document.addEventListener('mouseup', (event) => event.button === 0 && knockDesktop.toggle());
  }
  document.querySelector('#collapse').addEventListener('click', () => knockDesktop.toggle());
}

async function listen() {
  const response = await fetch('/api/requests', { headers });
  if (response.status === 401) return false;
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  let buffer = '';
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return true;
    const lines = (buffer + value).split('\n');
    buffer = lines.pop();
    if (lines.length) render(JSON.parse(lines.at(-1)));
  }
}

for (;;) {
  let authorized = true;
  try {
    authorized = await listen();
  } catch {
    // Server stopped or restarting; retry below.
  }
  render([]);
  if (!authorized) {
    statusLine.textContent = 'This link has expired. Open the new one printed by npm start.';
    break;
  }
  statusLine.textContent = 'Not connected. Claude Code is asking in the terminal instead.';
  await new Promise((resolve) => setTimeout(resolve, RETRY_MS));
}
