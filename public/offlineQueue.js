(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.WorkloomOfflineQueue = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  const DEFAULT_KEY = 'workloom.offline.queue';

  function createOfflineQueue(storage, key = DEFAULT_KEY) {
    if (!storage) throw new Error('A Storage implementation is required');

    const read = () => {
      try {
        const value = storage.getItem(key);
        const parsed = value ? JSON.parse(value) : [];
        return Array.isArray(parsed) ? parsed : [];
      } catch {
        return [];
      }
    };

    const replace = (mutations) => {
      if (mutations.length) storage.setItem(key, JSON.stringify(mutations));
      else storage.removeItem(key);
      return mutations;
    };

    const enqueue = (path, options) => {
      const mutations = read();
      mutations.push({ path, options });
      replace(mutations);
      return mutations;
    };

    const length = () => read().length;

    const drain = async (replay) => {
      let replayed = 0;
      const remaining = () => read();
      while (remaining().length) {
        const mutation = remaining()[0];
        try {
          await replay(mutation.path, mutation.options);
          replace(remaining().slice(1));
          replayed++;
        } catch (error) {
          if (error && error.status >= 400 && error.status < 500) {
            replace(remaining().slice(1));
            continue;
          }
          throw error;
        }
      }
      return { replayed, remaining: 0 };
    };

    return { key, read, replace, enqueue, length, drain };
  }

  return { DEFAULT_KEY, createOfflineQueue };
});
