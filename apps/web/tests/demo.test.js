import assert from 'node:assert/strict';
import { test } from 'node:test';
import { evaluate } from '../public/demo/evaluate.js';

const request = { flagKey: 'checkout', environment: 'dev', country: 'US' };
const success = (enabled, version) => ({
  ok: true,
  json: async () => ({ flagKey: 'checkout', environment: 'dev', enabled, configVersion: version, reason: 'test_rule' })
});

test('evaluates each customer and requests fresh decisions after a configuration change', async () => {
  let version = 1;
  const fetchFlag = async (url, options) => {
    assert.equal(url, '/api/evaluate');
    const body = JSON.parse(options.body);
    assert.equal(body.flagKey, 'checkout');
    assert.equal(body.environment, 'dev');
    assert.equal(body.context.attributes.country, 'US');
    return success(version === 1 && body.context.userId === 'first', version);
  };
  assert.deepEqual(await evaluate({ ...request, userId: 'first' }, fetchFlag),
    { enabled: true, available: true, reason: 'test_rule', version: 1 });
  assert.equal((await evaluate({ ...request, userId: 'second' }, fetchFlag)).enabled, false);
  version = 2;
  assert.deepEqual(await evaluate({ ...request, userId: 'first' }, fetchFlag),
    { enabled: false, available: true, reason: 'test_rule', version: 2 });
});

test('fails closed with an error on HTTP, network, and malformed responses', async () => {
  const cases = [
    async () => ({ ok: false, status: 404 }),
    async () => { throw new Error('offline'); },
    async () => ({ ok: true, json: async () => ({ enabled: true }) }),
    async () => ({ ok: true, json: async () => { throw new SyntaxError('invalid JSON'); } })
  ];
  for (const fetchFlag of cases) {
    const result = await evaluate({ ...request, userId: 'first' }, fetchFlag);
    assert.equal(result.enabled, false);
    assert.equal(result.available, false);
    assert.ok(result.error);
  }
});

test('times out a stalled request and uses standard checkout', async () => {
  const stalled = (_url, { signal }) => new Promise((_resolve, reject) => {
    const keepAlive = setTimeout(() => reject(new Error('timeout test failed')), 500);
    signal.addEventListener('abort', () => {
      clearTimeout(keepAlive);
      reject(signal.reason);
    }, { once: true });
  });
  const result = await evaluate({ ...request, userId: 'first' }, stalled, 10);
  assert.deepEqual(result, { enabled: false, available: false, error: 'Evaluation timed out.' });
});
