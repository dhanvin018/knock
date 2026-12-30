import { age, LEVELS, summarize } from './summary.js';

const RETRY_MS = 1500;
const CLICK_GUARD_MS = 600;
const BREATH_MS = 2000;

// Keep the token across reloads of this tab, but take it out of the address bar.
if (location.hash.length > 1) {
  sessionStorage.setItem('token', location.hash.slice(1));
  history.replaceState(null, '', location.pathname + location.search);
}
// Desktop views. 'popup' shows the requests. 'peek' is only the words
// "knock knock", and 'strip' only Tapper. They must not give away what Claude is asking,
// so they never put it in the page at all.
const view = ['popup', 'peek', 'strip'].find((name) => new URLSearchParams(location.search).has(name));
if (view) document.documentElement.classList.add(view);
const showsRequests = view !== 'peek' && view !== 'strip';
const headers = { Authorization: `Bearer ${sessionStorage.getItem('token') ?? ''}` };

const statusLine = document.querySelector('#status');
const looseRequests = document.querySelector('#requests'); // requests without a known session
const sessionList = document.querySelector('#sessions');
const clone = (id) => document.querySelector(id).content.firstElementChild.cloneNode(true);
const knocker = document.querySelector(view === 'peek' ? '#shout' : '#tapper');
const cards = new Map();
const panels = new Map();
let guardUntil = 0;

/** Show characters that could disguise a command, such as right-to-left overrides. */
function reveal(text) {
  return text.replace(
    /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g,
    (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`,
  );
}

function createCard(request) {
  const card = clone('#card');
  const find = (selector) => card.querySelector(selector);
  const summary = summarize(request);

  // textContent, never innerHTML: all of this comes from Claude.
  card.dataset.level = summary.level;
  find('.level').textContent = LEVELS[summary.level];
  find('.where').textContent = reveal(request.cwd.split(/[\\/]/).filter(Boolean).at(-1) ?? '');
  find('time').dataset.since = request.receivedAt;
  find('h3').textContent = reveal(summary.title);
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

  onClick(details, () => setExpanded(fields.hidden));
  onClick(find('[data-behavior=deny]'), () => decide(request.id, 'deny', card));
  onClick(allow, () => (reviewed ? decide(request.id, 'allow', card) : setExpanded(true)));
  return card;
}

function onClick(button, action) {
  button.addEventListener('click', (event) => {
    // Cards just moved, or the popup just opened: this click may be meant for something else.
    if (event.timeStamp >= guardUntil) action();
  });
}

function element(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}

/** Claude's questions, with its suggested options and room to type something else. */
function createQuestion(request) {
  const card = clone('#question');
  const form = card.querySelector('form');
  card.querySelector('time').dataset.since = request.receivedAt;
  const readers = request.input.questions.map(({ question, options, multiSelect }, index) => {
    const choices = (options ?? []).map(({ label, description }) => ({
      label,
      input: element('input', { type: multiSelect ? 'checkbox' : 'radio', name: `q${index}` }),
      description,
    }));
    const typed = element('input', { type: 'text', placeholder: choices.length ? 'Or type your own answer' : 'Type your answer', maxLength: 8000 });
    typed.setAttribute('aria-label', `Your own answer to: ${question}`);
    // Typing replaces a single choice, so make that visible.
    typed.addEventListener('input', () => !multiSelect && choices.forEach(({ input }) => (input.checked = false)));
    choices.forEach(({ input }) => input.addEventListener('change', () => !multiSelect && (typed.value = '')));
    card.querySelector('.questions').append(
      element(
        'fieldset',
        {},
        element('legend', { textContent: reveal(question) }),
        ...choices.map(({ label, input, description }) =>
          element('label', {}, input, element('span', {}, element('b', { textContent: reveal(label) }), ` ${reveal(description ?? '')}`)),
        ),
        typed,
      ),
    );
    return () => [question, [...choices.filter(({ input }) => input.checked).map(({ label }) => label), typed.value.trim()].filter(Boolean).join(', ')];
  });
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    if (event.timeStamp < guardUntil) return;
    const answers = Object.fromEntries(readers.map((read) => read()));
    if (Object.values(answers).some((answer) => !answer)) return showError(card, 'Answer every question first.');
    decide(request.id, 'answer', card, answers);
  });
  onClick(card.querySelector('.terminal'), () => decide(request.id, 'terminal', card));
  return card;
}

function showError(card, message) {
  const error = card.querySelector('.error');
  error.textContent = message;
  error.hidden = !message;
}

const send = (path, method, body) =>
  fetch(path, { method, headers: { ...headers, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });

/** Brings the session's own window forward, or opens it in a new terminal. */
async function showSession(id, panel) {
  const button = panel.querySelector('.open');
  const label = button.textContent;
  button.disabled = true;
  button.textContent = 'Opening…';
  showError(panel, '');
  try {
    const response = await send(`/api/sessions/${encodeURIComponent(id)}/open`, 'POST');
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const { result } = await response.json();
    if (result === 'blocked') {
      showError(panel, 'The session is open, but Windows kept it in the background. Look for it on the taskbar.');
    } else if (view === 'popup') {
      knockDesktop.collapse(); // it would cover the window that just opened
    }
  } catch {
    showError(panel, 'Could not open the session.');
  }
  button.disabled = false;
  button.textContent = label;
}

function createPanel(id) {
  const panel = clone('#session');
  const path = `/api/sessions/${encodeURIComponent(id)}`;
  const form = panel.querySelector('.composer');
  const box = form.querySelector('textarea');
  onClick(panel.querySelector('.open'), () => showSession(id, panel));

  box.addEventListener('keydown', (event) => {
    // isComposing: Enter is confirming a word in an input method, not sending.
    if (event.key !== 'Enter' || event.shiftKey || event.isComposing) return;
    event.preventDefault();
    form.requestSubmit(form.querySelector(event.ctrlKey ? '[data-mode=queue]' : 'button:not([hidden])'));
  });
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const text = box.value;
    if (!text.trim() || box.readOnly) return;
    box.readOnly = true;
    showError(panel, '');
    try {
      const response = await send(`${path}/messages`, 'POST', { text, mode: event.submitter?.dataset.mode ?? 'steer' });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      box.value = '';
    } catch {
      showError(panel, 'Your message was not sent. Try again.');
    }
    box.readOnly = false;
  });
  panel.querySelector('.messages').addEventListener('click', async ({ target }) => {
    if (!target.dataset.message) return;
    target.disabled = true;
    await send(`${path}/messages/${target.dataset.message}`, 'DELETE').catch(() => (target.disabled = false));
  });
  return panel;
}

const STATES = { needs: 'Needs you', working: 'Working', waiting: 'Needs you', idle: 'Idle' };

function updatePanel(panel, session, asking) {
  const find = (selector) => panel.querySelector(selector);
  const set = (selector, text) => {
    // Only touch what changed, so selected text and screen readers are left alone.
    if (find(selector).textContent !== text) find(selector).textContent = text;
  };
  const { status, activity, connected, messages } = session;
  const state = asking ? 'needs' : status;
  panel.dataset.state = state;
  set('.state', STATES[state]);
  set('h2', reveal(session.title));
  set('.where', reveal(session.cwd));
  let doing = '';
  if (!asking && status === 'waiting') doing = `Waiting in its own window${session.waitingFor ? `: ${session.waitingFor}` : ''}`;
  else if (!asking && status === 'working') doing = activity ? activity.preview || activity.title : connected ? 'Thinking…' : '';
  set('.activity', reveal(doing));
  find('.activity').title = activity?.title ?? '';
  set('.last', status === 'idle' ? reveal(session.lastMessage) : '');
  find('.open').hidden = !session.canOpen;

  const list = find('.messages');
  const key = JSON.stringify(messages);
  if (list.dataset.key !== key) {
    list.dataset.key = key;
    list.replaceChildren(
      ...messages.map(({ id, text, mode }) => {
        const cancel = element('button', { type: 'button', className: 'link', textContent: 'Cancel' });
        cancel.dataset.message = id;
        return element('li', {}, element('b', { textContent: mode === 'steer' ? 'Next step' : 'Queued' }), element('span', { textContent: reveal(text) }), cancel);
      }),
    );
  }

  const idle = status === 'idle';
  find('.composer').hidden = !connected;
  find('[data-mode=steer]').hidden = idle;
  set('[data-mode=queue]', idle ? 'Send' : 'Queue');
  const box = find('textarea');
  box.placeholder = idle ? 'Reply or send the next prompt' : 'Steer it now, or queue the next prompt';
  box.setAttribute('aria-label', `Message to ${session.title}`);
  let note = '';
  if (!connected) note = 'View only until Knock is connected and this session reports in.';
  else if (!session.reachable && messages.length) note = 'This session is paused. Your message is sent after its next turn.';
  set('.note', note);
}

function updateAges() {
  for (const time of document.querySelectorAll('time')) {
    time.textContent = age(Date.now() - Number(time.dataset.since));
  }
}
setInterval(updateAges, 15_000);

const still = matchMedia('(prefers-reduced-motion: reduce)');
if (view === 'strip' || !view) {
  setInterval(() => knocker.classList.toggle('inhaling', !still.matches && !knocker.classList.contains('inhaling')), BREATH_MS);
}

async function decide(id, behavior, card, answers) {
  const buttons = card.querySelectorAll('button');
  buttons.forEach((button) => (button.disabled = true));
  showError(card, '');
  try {
    const response = await send(`/api/requests/${id}/decision`, 'POST', { behavior, answers });
    // 409 means it is no longer waiting; the stream removes the card.
    if (!response.ok && response.status !== 409) throw new Error(`HTTP ${response.status}`);
  } catch {
    showError(card, 'Your answer did not get through. Try again, or answer in the terminal.');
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
  knocker.classList.remove('knocking');
  knocker.getBoundingClientRect(); // makes the browser notice the class was gone
  knocker.classList.add('knocking');
}

function render({ requests, sessions }) {
  if (showsRequests) renderSessions(sessions, new Set(requests.map((request) => request.sessionId)));
  const ids = new Set(requests.map((request) => request.id));
  for (const [id, card] of cards) {
    if (ids.has(id)) continue;
    card.remove();
    cards.delete(id);
    guardClicks();
  }
  for (const request of requests) {
    if (cards.has(request.id)) continue;
    const create = request.kind === 'question' ? createQuestion : createCard;
    const card = showsRequests ? create(request) : document.createElement('i');
    cards.set(request.id, card);
    // newest first, like Windows notifications
    if (showsRequests) (panels.get(request.sessionId)?.querySelector('.requests') ?? looseRequests).prepend(card);
    // The other cards may have moved, putting this one's buttons where theirs were.
    guardClicks();
    knock();
  }
  updateAges();
  const waiting = requests.length;
  document.documentElement.classList.toggle('waiting', waiting > 0);
  document.title = waiting ? `(${waiting}) Knock` : 'Knock';
  const count = waiting || sessions.length;
  const word = element('span', { textContent: waiting ? ' waiting' : count === 1 ? ' session' : ' sessions' }); // hidden when the taskbar is crowded
  const text = `${count}${word.textContent}`;
  if (statusLine.textContent !== text) statusLine.replaceChildren(String(count), word);
}

function renderSessions(sessions, asking) {
  const ids = new Set(sessions.map((session) => session.id));
  for (const [id, panel] of panels) {
    if (ids.has(id)) continue;
    looseRequests.append(...panel.querySelectorAll('.requests > article')); // still waiting for an answer
    panel.remove();
    panels.delete(id);
    guardClicks();
  }
  for (const session of sessions) {
    let panel = panels.get(session.id);
    if (!panel) {
      panel = createPanel(session.id);
      panels.set(session.id, panel);
      sessionList.append(panel);
      guardClicks();
    }
    const before = panel.offsetHeight;
    const state = panel.dataset.state;
    updatePanel(panel, session, asking.has(session.id));
    // Buttons further down moved, so a click may be meant for what was there.
    if (panel.offsetHeight !== before || panel.dataset.state !== state) guardClicks();
  }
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
  const response = await fetch('/api/state', { headers });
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
  render({ requests: [], sessions: [] });
  if (!authorized) {
    statusLine.textContent = 'This link has expired. Open the new one printed by npm start.';
    break;
  }
  statusLine.textContent = 'Not connected. Claude Code is asking in the terminal instead.';
  await new Promise((resolve) => setTimeout(resolve, RETRY_MS));
}
