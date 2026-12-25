import test from 'node:test';
import assert from 'node:assert/strict';
import { retry } from '../src/retry.mjs';

test('returns immediately when the operation succeeds', async () => {
  let calls = 0;
  const delays = [];
  const value = await retry(async ({ attempt, signal }) => {
    calls++;
    assert.equal(attempt, 1);
    assert.equal(signal, undefined);
    return 42;
  }, { sleep: async ms => delays.push(ms) });
  assert.equal(value, 42);
  assert.equal(calls, 1);
  assert.deepEqual(delays, []);
});

test('retries failures with capped exponential backoff', async () => {
  let calls = 0;
  const delays = [];
  const attemptNumbers = [];
  const value = await retry(async ({ attempt }) => {
    calls++;
    attemptNumbers.push(attempt);
    if (calls < 4) throw Object.assign(new Error('temporary'), { retryable: true });
    return 'ok';
  }, { attempts: 4, baseDelayMs: 10, maxDelayMs: 25, shouldRetry: error => error.retryable === true, sleep: async ms => delays.push(ms) });
  assert.equal(value, 'ok');
  assert.equal(calls, 4);
  assert.deepEqual(attemptNumbers, [1, 2, 3, 4]);
  assert.deepEqual(delays, [10, 20, 25]);
});

test('does not retry non-retryable failures', async () => {
  let calls = 0;
  const expected = new Error('permanent');
  await assert.rejects(retry(async () => { calls++; throw expected; }, { attempts: 5, shouldRetry: () => false, sleep: async () => assert.fail('must not sleep') }), error => error === expected);
  assert.equal(calls, 1);
});

test('throws the last error after exhausting attempts', async () => {
  let calls = 0;
  const expected = new Error('last');
  await assert.rejects(retry(async () => { calls++; throw expected; }, { attempts: 3, shouldRetry: () => true, sleep: async () => {} }), error => error === expected);
  assert.equal(calls, 3);
});

test('honors an already-aborted signal without starting', async () => {
  const controller = new AbortController();
  controller.abort();
  let calls = 0;
  await assert.rejects(retry(async () => { calls++; }, { signal: controller.signal }), { name: 'AbortError' });
  assert.equal(calls, 0);
});

test('does not start a retry after cancellation during backoff', async () => {
  const controller = new AbortController();
  let calls = 0;
  await assert.rejects(retry(async () => { calls++; throw new Error('temporary'); }, { attempts: 3, shouldRetry: () => true, signal: controller.signal, sleep: async () => controller.abort() }), { name: 'AbortError' });
  assert.equal(calls, 1);
});

test('cancels during the default backoff sleep', async () => {
  const controller = new AbortController();
  let calls = 0;
  const pending = retry(async () => { calls++; throw new Error('temporary'); }, { attempts: 3, baseDelayMs: 1000, maxDelayMs: 1000, signal: controller.signal });
  setTimeout(() => controller.abort(), 0);
  await assert.rejects(pending, { name: 'AbortError' });
  assert.equal(calls, 1);
});

test('cancels while the operation itself is still pending', async () => {
  const controller = new AbortController();
  let calls = 0;
  let predicateCalls = 0;
  const pending = retry(async () => { calls++; return new Promise(() => {}); }, { signal: controller.signal, shouldRetry: () => { predicateCalls++; return true; } });
  setTimeout(() => controller.abort(), 0);
  await assert.rejects(pending, { name: 'AbortError' });
  assert.equal(calls, 1);
  assert.equal(predicateCalls, 0);
});

test('validates attempt and delay options', async () => {
  await assert.rejects(retry(async () => 1, { attempts: 0 }), /attempts/i);
  await assert.rejects(retry(async () => 1, { attempts: 1.5 }), /attempts/i);
  await assert.rejects(retry(async () => 1, { baseDelayMs: -1 }), /delay/i);
  await assert.rejects(retry(async () => 1, { baseDelayMs: Infinity }), /delay/i);
  await assert.rejects(retry(async () => 1, { maxDelayMs: -1 }), /delay/i);
  await assert.rejects(retry(async () => 1, { baseDelayMs: 10, maxDelayMs: 5 }), /max|delay/i);
});

test('validates operation, options, callbacks and signal', async () => {
  await assert.rejects(retry(null), /operation/i);
  await assert.rejects(retry(async () => 1, null), /options/i);
  await assert.rejects(retry(async () => 1, []), /options/i);
  await assert.rejects(retry(async () => 1, { shouldRetry: true }), /shouldRetry/i);
  await assert.rejects(retry(async () => 1, { sleep: 4 }), /sleep/i);
  await assert.rejects(retry(async () => 1, { signal: {} }), /signal/i);
});

test('propagates synchronous operation errors without retry when predicate declines', async () => {
  const expected = new TypeError('sync failure');
  let calls = 0;
  await assert.rejects(retry(() => { calls++; throw expected; }, { shouldRetry: () => false }), error => error === expected);
  assert.equal(calls, 1);
});

test('propagates synchronous predicate and sleep errors', async () => {
  const predicateError = new Error('predicate failed');
  await assert.rejects(retry(() => { throw new Error('operation failed'); }, { shouldRetry: () => { throw predicateError; } }), error => error === predicateError);
  const sleepError = new Error('sleep failed');
  await assert.rejects(retry(() => { throw new Error('operation failed'); }, { shouldRetry: () => true, sleep: () => { throw sleepError; } }), error => error === sleepError);
});

test('does not invoke operation if aborted before its scheduled microtask', async () => {
  const controller = new AbortController();
  let calls = 0;
  const pending = retry(() => { calls++; return 1; }, { signal: controller.signal });
  controller.abort();
  await assert.rejects(pending, { name: 'AbortError' });
  assert.equal(calls, 0);
});

test('removes abort listener after successful operation', async () => {
  const controller = new AbortController();
  let adds = 0;
  let removes = 0;
  const signal = {
    get aborted() { return controller.signal.aborted; },
    addEventListener(...args) { adds++; controller.signal.addEventListener(...args); },
    removeEventListener(...args) { removes++; controller.signal.removeEventListener(...args); },
  };
  assert.equal(await retry(() => 'done', { signal }), 'done');
  assert.equal(adds, 1);
  assert.equal(removes, 1);
});

test('removes abort listener after cancelled pending operation', async () => {
  const controller = new AbortController();
  let removes = 0;
  const signal = {
    get aborted() { return controller.signal.aborted; },
    addEventListener(...args) { controller.signal.addEventListener(...args); },
    removeEventListener(...args) { removes++; controller.signal.removeEventListener(...args); },
  };
  const pending = retry(() => new Promise(() => {}), { signal });
  controller.abort();
  await assert.rejects(pending, { name: 'AbortError' });
  assert.equal(removes, 1);
});

test('does not retry an AbortError thrown by operation', async () => {
  let calls = 0;
  const expected = Object.assign(new Error('aborted'), { name: 'AbortError' });
  await assert.rejects(retry(() => { calls++; throw expected; }, { attempts: 4, shouldRetry: () => true }), error => error === expected);
  assert.equal(calls, 1);
});

test('passes attempt metadata to operation and retry predicate', async () => {
  const seen = [];
  let calls = 0;
  const result = await retry(({ attempt }) => { calls++; if (attempt < 2) throw new Error('retry'); return attempt; }, {
    attempts: 2,
    shouldRetry: (_error, attempt) => { seen.push(attempt); return true; },
    sleep: async () => {},
  });
  assert.equal(result, 2);
  assert.equal(calls, 2);
  assert.deepEqual(seen, [1]);
});
