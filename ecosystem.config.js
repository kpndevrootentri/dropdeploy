// PM2 processes: `pm2 start ecosystem.config.js && pm2 save` (docs/deployment.md, Step 13).
// Each process reads .env from the app directory itself: Next.js for the app,
// src/lib/load-env.ts for the workers.
/* eslint-disable @typescript-eslint/no-require-imports -- PM2 loads this file as CommonJS */
const path = require('path');
const os = require('os');

// ~/logs/<name>.log and <name>-error.log; the directory must exist before `pm2 start`.
const logs = (name) => ({
  log_file: path.join(os.homedir(), 'logs', `${name}.log`),
  error_file: path.join(os.homedir(), 'logs', `${name}-error.log`),
});

// One instance each, forked. A worker exits when startup fails, so the delay keeps
// PM2 from restarting it in a tight loop.
const common = { cwd: __dirname, instances: 1, exec_mode: 'fork', max_restarts: 10 };

module.exports = {
  apps: [
    {
      ...common,
      name: 'dropdeploy-app',
      script: 'node_modules/.bin/next',
      // Loopback only, as in `npm start`: the edge proxies to 127.0.0.1:3000.
      args: 'start -H 127.0.0.1',
      restart_delay: 3000,
      ...logs('app'),
    },
    {
      ...common,
      name: 'dropdeploy-worker',
      script: 'node_modules/.bin/tsx',
      args: 'src/workers/deployment.worker.ts',
      restart_delay: 5000,
      ...logs('worker'),
    },
    {
      ...common,
      // One instance only: its sweep is a repeatable BullMQ job, and a second copy would duplicate the DNS checks.
      name: 'dropdeploy-domains',
      script: 'node_modules/.bin/tsx',
      args: 'src/workers/domain.worker.ts',
      restart_delay: 5000,
      ...logs('domains'),
    },
  ],
};
