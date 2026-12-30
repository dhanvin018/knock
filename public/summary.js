// Turns a request into the few words shown in its compact card.
//
// Claude Code sends no risk level, so Knock works one out. The rules only ever err
// towards caution: a shell command is never "read", and anything unknown is "change".
export const LEVELS = { read: 'Read only', change: 'Makes changes', high: 'High risk' };

const READ_ONLY_TOOLS = new Set(['Read', 'Glob', 'Grep', 'LS', 'NotebookRead']);

const HIGH_RISK_COMMANDS = [
  /\brm\s+(-\w+\s+|--\w[\w-]*\s+)*(-\w*[rf]|--recursive|--force)/i,
  /\b(remove-item|ri|rmdir|rd|del|erase)\b.*(\s-(r|fo)\w*|\s\/[sq]\b)/i,
  /\bfind\b.*\s-(delete|exec)\b/i,
  /\bgit\b.*\bpush\b.*(\s-\w*f|--force|--delete|--mirror|\s\+\S)/i,
  /\bgit\b.*\b(reset\s+--hard|clean\s+-\w*f|branch\s+-D\b|filter-branch|filter-repo)/,
  /\bgit\b.*\b(checkout|restore)\s+(--\s+)?\.(\s|$)/i,
  /(^|[\s;&|(])(sudo|doas|runas|su)\s/i,
  /\b(curl|wget|iwr|irm|invoke-webrequest|invoke-restmethod)\b.*\|\s*(\S*\/)?(sudo|ba|z|da)?(sh|python\d?|node|iex|invoke-expression)\b/i,
  /\b(iex|invoke-expression|eval)\b/i,
  /\b(drop|truncate)\s+(table|database|schema)\b|\bdelete\s+from\b/i,
  /\b(mkfs|fdisk|diskpart|shutdown|format-volume|clear-disk)\b|\bdd\s+.*\bof=/i,
  /\b(chmod|chown|icacls|takeown)\b.*(\s-R\b|777|\s\/t\b|\s\/grant\b)/i,
  /\b(npm|pnpm|yarn|cargo|twine|gem)\s+(publish|upload|push)\b/i,
  /\b(terraform|kubectl|helm|aws|az|gcloud|gh)\b.*\b(destroy|delete|terminate\S*|uninstall|rb|rm)\b/i,
  /\breg(\.exe)?\s+(add|delete)\b|\bset-executionpolicy\b/i,
  /\.(ssh|aws|gnupg)[\\/]|\bid_(rsa|ed25519)\b/i,
];
const SENSITIVE_PATH = /(^|[\\/])(\.ssh|\.aws|\.gnupg|\.git|\.claude|\.env[^\\/]*|id_rsa|id_ed25519|credentials[^\\/]*)([\\/]|$)/i;

export function levelOf({ tool, input }) {
  // Set by Claude itself when it wants to run outside the sandbox.
  if (input.dangerouslyDisableSandbox) return 'high';
  // Newlines count as spaces, so a command can't hide its flags on the next line.
  const command = typeof input.command === 'string' ? input.command.replace(/[\\`^]?\r?\n/g, ' ') : '';
  if (HIGH_RISK_COMMANDS.some((pattern) => pattern.test(command))) return 'high';
  if (SENSITIVE_PATH.test(String(input.file_path ?? input.notebook_path ?? input.path ?? ''))) return 'high';
  return READ_ONLY_TOOLS.has(tool) ? 'read' : 'change';
}

const PREVIEW_FIELDS = ['command', 'file_path', 'notebook_path', 'url', 'query', 'pattern', 'path'];
const PREVIEW_LIMIT = 120;

const fileName = (path) => String(path ?? '').split(/[\\/]/).filter(Boolean).at(-1) ?? 'a file';

function titleOf(tool, input) {
  if (typeof input.description === 'string' && input.description.trim()) return input.description.trim();
  const mcp = tool.match(/^mcp__(.+?)__(.+)$/);
  if (mcp) return `Use ${mcp[2].replaceAll('_', ' ')} from ${mcp[1].replaceAll('_', ' ')}`;
  switch (tool) {
    case 'Read':
      return `Read ${fileName(input.file_path)}`;
    case 'Edit':
    case 'MultiEdit':
      return `Edit ${fileName(input.file_path)}`;
    case 'NotebookEdit':
      return `Edit ${fileName(input.notebook_path)}`;
    case 'Write':
      return `Write ${fileName(input.file_path)}`;
    case 'WebFetch':
      return 'Open a web page';
    case 'WebSearch':
      return 'Search the web';
    case 'Glob':
    case 'Grep':
      return 'Search files';
    case 'Bash':
    case 'PowerShell':
      return 'Run a command';
    default:
      return `Use ${tool}`;
  }
}

/**
 * needsReview is true when the card leaves something out, so that nobody approves
 * a command whose dangerous half was cut off.
 */
export function summarize({ tool, input }) {
  const previewField = PREVIEW_FIELDS.find((name) => typeof input[name] === 'string' && input[name]);
  const preview = previewField ? input[previewField] : '';
  const rest = Object.entries(input).filter(([name]) => name !== previewField && name !== 'description');
  const isShort = ([, value]) => ['number', 'boolean'].includes(typeof value);
  return {
    title: titleOf(tool, input),
    preview: preview.length > PREVIEW_LIMIT ? `${preview.slice(0, PREVIEW_LIMIT)}…` : preview,
    options: rest.filter(isShort).map(([name, value]) => `${name}: ${value}`),
    level: levelOf({ tool, input }),
    needsReview: preview.length > PREVIEW_LIMIT || /[\r\n]/.test(preview) || !rest.every(isShort),
  };
}

export function age(milliseconds) {
  const minutes = Math.floor(milliseconds / 60_000);
  return minutes < 1 ? 'now' : `${minutes} min`;
}
