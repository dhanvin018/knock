import { age, LEVELS, summarize } from './summary.js';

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
  const find = (selector) => card.querySelector(selector);
  const summary = summarize(request);

  // textContent, never innerHTML: all of this comes from Claude.
  card.dataset.level = summary.level;
  find('.level').textContent = LEVELS[summary.level];
  find('.where').textContent = reveal(request.cwd.split(/[\\/]/).filter(Boolean).at(-1) ?? '');
  find('time').dataset.since = request.receivedAt;
  find('h2').textContent = reveal(summary.title);
  find('.preview').textContent = reveal(summary.preview);
  find('.options').textContent = reveal(summary.options.join(', '));

  const fields = find('dl');
  for (const [name, value] of Object.entries({ tool: request.tool, folder: request.cwd, ...request.input })) {
    const term = document.createElement('dt');
    const detail = document.createElement('dd');
    term.textContent = reveal(name);
    detail.textContent = reveal(typeof value === 'string' ? value : JSON.stringify(value, null, 2));
    fields.append(term, detail);
  }

  const allow = find('[data-behavior=allow]');
  const details = find('.details');
  let reviewed = !summary.needsReview;
  const allowLabel = allow.textContent;
  if (!reviewed) allow.textContent = 'Review';

  function setExpanded(expanded) {
    fields.hidden = !expanded;
    details.setAttribute('aria-expanded', expanded);
    details.textContent = expanded ? 'Less' : 'Details';
    if (expanded) {
      reviewed = true;
      allow.textContent = allowLabel;
      card.scrollIntoView({ block: 'nearest' });
    }
    guardClicks(); // everything just moved
  }

  function onClick(button, action) {
    button.addEventListener('click', (event) => {
      // Cards just moved, or the popup just opened: this click may be meant for something else.
      if (event.timeStamp >= guardUntil) action();
    });
  }
  const session = find('.session');
  session.hidden = !request.canOpenSession;
  onClick(session, () => showSession(request.id, session, find('.error')));
  onClick(details, () => setExpanded(fields.hidden));
  onClick(find('[data-behavior=deny]'), () => decide(request.id, 'deny', card));
  onClick(allow, () => (reviewed ? decide(request.id, 'allow', card) : setExpanded(true)));
  return card;
}

/** Brings the session's own window forward, or opens it in a new terminal. */
async function showSession(id, button, error) {
  const label = button.textContent;
  button.disabled = true;
  button.textContent = 'Opening…';
  error.hidden = true;
  try {
    const response = await fetch(`/api/requests/${id}/open-session`, { method: 'POST', headers });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const { result } = await response.json();
    if (result === 'blocked') {
      error.textContent = 'The session is open, but Windows kept it in the background. Look for it on the taskbar.';
      error.hidden = false;
    } else if (view === 'popup') {
      knockDesktop.collapse(); // it would cover the window that just opened
    }
  } catch {
    error.textContent = 'Could not open the session.';
    error.hidden = false;
  }
  button.disabled = false;
  button.textContent = label;
}

function updateAges() {
  for (const time of container.querySelectorAll('time')) {
    time.textContent = age(Date.now() - Number(time.dataset.since));
  }
}
setInterval(updateAges, 15_000);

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
    if (showsRequests) container.prepend(card); // newest first, like Windows notifications
    // The other cards may have moved, putting this one's buttons where theirs were.
    guardClicks();
    knock();
  }
  updateAges();
  const count = requests.length;
  document.title = count ? `(${count}) Knock` : 'Knock';
  const word = document.createElement('span'); // hidden when the taskbar is crowded
  word.textContent = ' waiting';
  statusLine.replaceChildren(...(count ? [String(count), word] : ['Nothing waiting']));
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
