import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const RELAY = fileURLToPath(new URL('../hook/relay.js', import.meta.url));
// The installed app brings its own Node, next to the app folder.
const BUNDLED_NODE = fileURLToPath(new URL('../../node.exe', import.meta.url));
const NODE = existsSync(BUNDLED_NODE) ? BUNDLED_NODE : 'node';
const REPLIES = ['UserPromptSubmit', 'PermissionRequest', 'PostToolUse', 'PostToolUseFailure', 'Stop', 'Interrupt', 'SessionEnd'];
const DAY_SECONDS = 24 * 60 * 60;

const relay = (options = {}, ...args) => ({ type: 'command', command: NODE, args: [RELAY, ...args], ...options });
const waiter = () => ({ hooks: [relay({ asyncRewake: true, timeout: DAY_SECONDS }, '--wait')] });

function isKnock(hook) {
  const viaRelay = hook.args?.some((argument) => /[\\/]hook[\\/]relay\.js$/.test(argument));
  // Earlier versions of Knock used an http hook.
  const viaHttp = hook.type === 'http' && /^http:\/\/127\.0\.0\.1:\d+\/hook$/.test(hook.url ?? '');
  return viaRelay || viaHttp;
}

export function removeHooks(settings) {
  const hooks = {};
  for (const [event, groups] of Object.entries(settings.hooks ?? {})) {
    const kept = groups
      .map((group) => ({ ...group, hooks: (group.hooks ?? []).filter((hook) => !isKnock(hook)) }))
      .filter((group) => group.hooks.length);
    if (kept.length) hooks[event] = kept;
  }
  const { hooks: _, ...rest } = settings;
  return Object.keys(hooks).length ? { ...rest, hooks } : rest;
}

export function addHooks(settings) {
  const result = removeHooks(settings);
  const hooks = { ...result.hooks };
  const add = (event, ...groups) => (hooks[event] = [...(hooks[event] ?? []), ...groups]);

  for (const event of REPLIES) add(event, { hooks: [relay({ timeout: event === 'PermissionRequest' ? 600 : 10 })] });
  add(
    'PreToolUse',
    { matcher: 'AskUserQuestion', hooks: [relay({ timeout: 600, statusMessage: 'Asked in Knock: answer there, or send it back here' })] },
    // Everything else only reports what is running, so Claude never waits for it.
    { matcher: '^(?!AskUserQuestion$)', hooks: [relay({ async: true, timeout: 10 })] },
  );
  add('Stop', waiter());
  add('SessionStart', waiter());
  return { ...result, hooks };
}
