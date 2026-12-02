// Tiny TTL cache with in-flight de-duplication. When the upstream fails but we
// hold an older value, serve it flagged `stale` so the dashboard never goes blank.
const store = new Map();

async function remember(key, ttlMs, fn) {
  const now = Date.now();
  const hit = store.get(key);
  if (hit && hit.value !== undefined && now - hit.at < ttlMs) {
    return { value: hit.value, fetchedAt: hit.at, stale: false };
  }
  if (hit && hit.pending) return hit.pending;

  const pending = (async () => {
    try {
      const value = await fn();
      store.set(key, { value, at: Date.now() });
      return { value, fetchedAt: Date.now(), stale: false };
    } catch (err) {
      if (hit && hit.value !== undefined) {
        store.set(key, { value: hit.value, at: hit.at });
        return { value: hit.value, fetchedAt: hit.at, stale: true, error: err.message };
      }
      store.delete(key);
      throw err;
    }
  })();
  store.set(key, { ...(hit || {}), pending });
  return pending;
}

function clear() { store.clear(); }

module.exports = { remember, clear };
