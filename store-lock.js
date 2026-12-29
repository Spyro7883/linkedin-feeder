(function (root) {
  // The LinkedIn tabs, the Feeder page, the menu and the import page all change
  // the same saved lists (posts, read state, sources). Each reads a list,
  // changes it and writes it back; two at once would lose one of the changes.
  // The background page is the only part they all reach, so it hands out a
  // lock, one holder at a time. Hold it only to read, change and write: never
  // while reading a LinkedIn page or waiting for anything else.

  // A holder that has not returned the lock by then has stopped, for example
  // because its tab was closed. Every change takes well under a second.
  const LEASE_MS = 10000;

  // In the background page.
  function createServer({ leaseMs = LEASE_MS, setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
    let last = Promise.resolve(); // Resolves when the latest holder returns the lock.
    let nextId = 1;
    const returns = new Map(); // Lock ID → returns that lock.

    function lock() {
      const id = nextId++;
      let returned;
      const held = new Promise(resolve => { returned = resolve; });
      const granted = last.then(() => {
        const timer = setTimer(() => unlock(id), leaseMs);
        returns.set(id, () => { clearTimer(timer); returned(); });
        return { id };
      });
      last = granted.then(() => held);
      return granted;
    }

    function unlock(id) {
      const giveBack = returns.get(id);
      if (!giveBack) return;
      returns.delete(id);
      giveBack();
    }

    // A change made by the background page itself.
    async function run(change) {
      const { id } = await lock();
      try { return await change(); } finally { unlock(id); }
    }

    // A message from another part of the extension, or undefined if it is not
    // about the lock.
    function handle(message) {
      if (message?.type === 'STORE_LOCK') return lock();
      if (message?.type === 'STORE_UNLOCK') { unlock(message.id); return Promise.resolve({ ok: true }); }
      return undefined;
    }

    return { run, handle, unlock };
  }

  // Elsewhere: make a change while holding the lock. runtime is the extension's
  // runtime API (chrome.runtime or browser.runtime). If the background page
  // cannot be reached, make the change anyway, as before there was a lock.
  async function run(runtime, change) {
    let lease = null;
    try { lease = await runtime.sendMessage({ type: 'STORE_LOCK' }); } catch {}
    try {
      return await change();
    } finally {
      if (lease?.id) {
        try { await runtime.sendMessage({ type: 'STORE_UNLOCK', id: lease.id }); } catch {}
      }
    }
  }

  const utils = { LEASE_MS, createServer, run };
  if (typeof module !== 'undefined' && module.exports) module.exports = utils;
  root.StoreLock = utils;
})(globalThis);
