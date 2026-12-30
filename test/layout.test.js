import assert from 'node:assert/strict';
import { test } from 'node:test';
import { peekBounds, popupBounds, stripBounds } from '../popup/layout.js';

const rect = (x, y, width, height) => ({ x, y, width, height });
const screen = rect(0, 0, 1536, 864);
const workArea = rect(0, 0, 1536, 816);
// Measured on a real Windows 11 desktop at 125% scaling.
const taskbar = {
  bar: rect(0, 816, 1536, 48),
  widgets: rect(10, 816, 44, 48),
  buttons: [rect(319, 816, 45, 48), rect(366, 824, 220, 32)],
};
const end = (r) => r.x + r.width;

test('Tapper stands on the taskbar, right of Widgets and clear of Start', () => {
  const strip = stripBounds({ screen, taskbar });
  assert.ok(strip.x >= end(taskbar.widgets) && strip.x <= end(taskbar.widgets) + 8);
  assert.ok(end(strip) <= taskbar.buttons[0].x);
  assert.ok(strip.y >= taskbar.bar.y && strip.y + strip.height <= 864);
});

test('Tapper follows a wider Widgets button, such as one showing the weather', () => {
  const widgets = rect(10, 816, 140, 48);
  const strip = stripBounds({ screen, taskbar: { ...taskbar, widgets } });
  assert.ok(strip.x >= end(widgets));
  assert.ok(end(strip) <= 319);
});

test('Tapper never covers a button: without room, he gives up', () => {
  const crowded = (x) => stripBounds({ screen, taskbar: { ...taskbar, buttons: [rect(x, 816, 45, 48)] } });
  assert.ok(end(crowded(220)) <= 220);
  assert.ok(end(crowded(187)) <= 187, 'measured with many apps open');
  assert.equal(crowded(120), null);
});

test('no strip without Widgets, without a taskbar, or with the taskbar elsewhere', () => {
  assert.equal(stripBounds({ screen, taskbar: null }), null);
  assert.equal(stripBounds({ screen, taskbar: { ...taskbar, widgets: null } }), null);
  assert.equal(stripBounds({ screen, taskbar: { ...taskbar, bar: rect(0, 0, 1536, 48) } }), null);
  assert.equal(stripBounds({ screen, taskbar: { ...taskbar, bar: rect(0, 0, 48, 864) } }), null);
  assert.equal(stripBounds({ screen, taskbar: { ...taskbar, bar: rect(0, 862, 1536, 48) } }), null, 'auto-hidden');
});

test('the popup sits above the taskbar, lined up with Tapper, and grows upward', () => {
  const strip = stripBounds({ screen, taskbar });
  const short = popupBounds({ workArea, strip, contentHeight: 200 });
  const tall = popupBounds({ workArea, strip, contentHeight: 400 });
  assert.equal(short.x, strip.x);
  assert.equal(short.y + short.height, 808);
  assert.equal(tall.y + tall.height, 808);
  assert.equal(tall.height, 400);
});

test('the popup stays on screen for huge requests and offset displays', () => {
  const offset = rect(-1920, 100, 1920, 1000);
  const popup = popupBounds({ workArea: offset, strip: null, contentHeight: 99999 });
  assert.equal(popup.x, -1912);
  assert.equal(popup.height, 600);
  assert.ok(popup.y >= offset.y);
});

test('Tapper pops up at the bottom left, over the spot he shrinks into', () => {
  const strip = stripBounds({ screen, taskbar });
  const peek = peekBounds({ workArea, strip });
  assert.equal(peek.x, strip.x);
  assert.equal(peek.y + peek.height, 816);
  assert.equal(peekBounds({ workArea, strip: null }).x, 8);
});
