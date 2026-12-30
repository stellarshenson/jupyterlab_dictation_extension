/**
 * Configuration for Playwright using default from @jupyterlab/galata
 */
const os = require('os');
const path = require('path');
const baseConfig = require('@jupyterlab/galata/lib/playwright-config');

// Galata pins the test server to 8888 and does not move it when the port is taken.
// JUPYTER_TEST_PORT moves the servers (jupyter_server_test_config.py) and the base URL together.
const PORT = Number(process.env.JUPYTER_TEST_PORT || '8888');

// One server per worker, on the ports from PORT up, so that no test shares its server with a test
// running beside it: jupyterlab-dictation start and stop (cli.spec.ts) reach every tab of a server.
// More workers than this (--workers) would have no server.
const WORKERS = Math.min(16, Math.ceil(os.availableParallelism() / 2));
const PORTS = Array.from({ length: WORKERS }, (_, index) => PORT + index);

// The servers and the workers, which run the CLI, inherit this.
process.env.PYTHONPATH = [path.join(__dirname, 'stubs'), process.env.PYTHONPATH]
  .filter(Boolean)
  .join(path.delimiter);

module.exports = {
  ...baseConfig,
  fullyParallel: true,
  workers: WORKERS,
  // Galata allows 60 s, too short for a test of several CLI commands on a machine loaded by other work.
  timeout: 120 * 1000,
  use: {
    ...baseConfig.use,
    // Galata films every test and keeps the film of a failed one, for a quarter of the run time or more.
    video: 'on-first-retry',
    // Without it a test browser can take client slots of the PulseAudio server of the running lab, which has 64.
    launchOptions: { args: ['--disable-audio-output'] },
    // Playwright loads this file in each worker, where it sets TEST_PARALLEL_INDEX from 0 up.
    baseURL: `http://localhost:${PORTS[process.env.TEST_PARALLEL_INDEX || 0]}`
  },
  webServer: {
    // Playwright starts a list of servers one after another; this starts them at the same time.
    // A server that ends, as on a port in use, ends them all and so the run: the suite never
    // adopts a server it did not start - on 8888 that is a developer's own lab.
    command: `for port in ${PORTS.join(' ')}; do (JUPYTER_TEST_PORT=$port jlpm start; kill 0) & done; wait`,
    // Each server has logged its address.
    wait: {
      stderr: new RegExp(`^${PORTS.map(p => `(?=[^]*:${p}/lab)`).join('')}`)
    },
    timeout: 120 * 1000,
    reuseExistingServer: false
  }
};
