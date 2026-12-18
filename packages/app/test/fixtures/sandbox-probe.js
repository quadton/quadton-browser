// Plain JS probe used only by browser sandbox checks. It reports what the
// extension worker exposes instead of trying to do real network work.
export default async function activate(quadton) {
  const outcome = {};
  outcome.fetchType = typeof globalThis.fetch;
  outcome.xhrType = typeof XMLHttpRequest;
  outcome.websocketType = typeof WebSocket;
  outcome.importScriptsType = typeof importScripts;
  try {
    await fetch('http://127.0.0.1/private');
    outcome.directFetch = 'allowed';
  } catch (error) {
    outcome.directFetch = 'blocked:' + (error && error.message ? error.message : String(error));
  }
  try {
    await quadton.network.fetch('http://127.0.0.1/private');
    outcome.apiFetch = 'allowed';
  } catch (error) {
    outcome.apiFetch = 'blocked:' + (error && error.message ? error.message : String(error));
  }
  quadton.contentStyles.set(JSON.stringify(outcome));
}
