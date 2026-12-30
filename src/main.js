import { loadHookToken, newToken, PORT } from './config.js';
import { createApp } from './server.js';
import { listSessions, openSession } from './session/open.js';

const uiToken = newToken();
const app = createApp({ hookToken: await loadHookToken(), uiToken, openSession, listSessions });

app.server.on('error', (error) => {
  console.error(error.code === 'EADDRINUSE' ? `Port ${PORT} is in use. Is Knock already running?` : error);
  process.exit(1);
});

app.server.listen(PORT, '127.0.0.1', () => {
  // The part after # never leaves the browser, so the token stays out of requests and logs.
  console.log(`Knock is running. Open:\n  http://127.0.0.1:${PORT}/#${uiToken}\n\nCtrl+C stops it; waiting requests go back to the terminal.`);
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, async () => {
    await app.close();
    process.exit(0);
  });
}
