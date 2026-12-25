function abortError() {
  const error = new Error('Operation aborted');
  error.name = 'AbortError';
  return error;
}

function runAbortable(work, signal) {
  if (!signal) return Promise.resolve().then(work);
  if (signal.aborted) return Promise.reject(abortError());

  let onAbort;
  const aborted = new Promise((_, reject) => {
    onAbort = () => reject(abortError());
    signal.addEventListener('abort', onAbort, { once: true });
  });
  const operation = Promise.resolve().then(() => {
    // The signal can abort after the initial check but before this microtask.
    if (signal.aborted) throw abortError();
    return work();
  });
  return Promise.race([operation, aborted])
    .finally(() => signal.removeEventListener('abort', onAbort));
}

function defaultSleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(abortError());

    let timer;
    let onAbort;
    const cleanup = () => {
      if (timer !== undefined) clearTimeout(timer);
      if (signal && onAbort) signal.removeEventListener('abort', onAbort);
    };

    timer = setTimeout(() => {
      cleanup();
      resolve();
    }, ms);

    if (signal) {
      onAbort = () => {
        cleanup();
        reject(abortError());
      };
      signal.addEventListener('abort', onAbort, { once: true });
    }
  });
}

export async function retry(operation, options = {}) {
  if (typeof operation !== 'function') throw new TypeError('operation must be a function');
  if (options === null || typeof options !== 'object' || Array.isArray(options)) throw new TypeError('options must be an object');
  const { attempts = 3, baseDelayMs = 100, maxDelayMs = 3000, shouldRetry = () => true, sleep = defaultSleep, signal } = options;
  if (typeof shouldRetry !== 'function') throw new TypeError('shouldRetry must be a function');
  if (typeof sleep !== 'function') throw new TypeError('sleep must be a function');
  if (!Number.isInteger(attempts) || attempts < 1) throw new RangeError('attempts must be an integer >= 1');
  if (!Number.isFinite(baseDelayMs) || baseDelayMs < 0) throw new RangeError('baseDelayMs must be a finite number >= 0');
  if (!Number.isFinite(maxDelayMs) || maxDelayMs < baseDelayMs) throw new RangeError('maxDelayMs must be a finite number >= baseDelayMs');
  if (signal !== undefined && (!signal || typeof signal.aborted !== 'boolean' || typeof signal.addEventListener !== 'function' || typeof signal.removeEventListener !== 'function')) {
    throw new TypeError('signal must be an AbortSignal');
  }
  let delay = baseDelayMs;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    if (signal?.aborted) throw abortError();
    try {
      return await runAbortable(() => operation({ attempt, signal }), signal);
    } catch (error) {
      if (signal?.aborted) throw abortError();
      if (error?.name === 'AbortError' || attempt === attempts) throw error;
      if (!shouldRetry(error, attempt)) throw error;
      await runAbortable(() => sleep(delay, signal), signal);
      delay = Math.min(delay * 2, maxDelayMs);
    }
  }
  // Every valid attempt sequence returns a value or throws above.
}

export { defaultSleep, runAbortable };
