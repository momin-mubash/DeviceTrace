// test/deviceRegistry.test.js
//
// Integration tests for the Redis-backed registry. They need a running Redis
// (`docker compose up -d redis`) and skip themselves if they can't reach one.
//
// Safety: these tests call FLUSHDB. They use Redis database 15 by default
// (redis://localhost:6380/15) and refuse to run against database 0, so they
// can't wipe the data you see in the demo. Override with TEST_REDIS_URL.

process.env.REDIS_URL = process.env.TEST_REDIS_URL || 'redis://localhost:6380/15';
process.env.MAX_EVENTS_PER_DEVICE = '5'; // small cap so the trimming test is quick

const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { createClient } = require('redis');

const testDb = new URL(process.env.REDIS_URL).pathname.replace('/', '');
if (testDb === '' || testDb === '0') {
  throw new Error('Refusing to run: the test Redis URL must name a non-zero database (e.g. /15).');
}

const { redisClient, connectRedis, disconnectRedis } = require('../services/redisClient');
const registry = require('../services/deviceRegistry');

let redisAvailable = false;

// Timestamps have millisecond resolution, so pause briefly between steps
// whose order matters.
const tick = () => new Promise((resolve) => setTimeout(resolve, 5));

before(async () => {
  // Quick reachability check that gives up fast instead of retrying forever.
  const probe = createClient({
    url: process.env.REDIS_URL,
    socket: { reconnectStrategy: false, connectTimeout: 1000 },
  });
  probe.on('error', () => {});
  try {
    await probe.connect();
    await probe.quit();
    redisAvailable = true;
    await connectRedis();
  } catch {
    redisAvailable = false;
  }
});

beforeEach(async () => {
  if (redisAvailable) await redisClient.flushDb();
});

after(async () => {
  if (redisAvailable) {
    await redisClient.flushDb();
    await disconnectRedis();
  }
});

const needsRedis = (t) => {
  if (!redisAvailable) {
    t.skip('Redis is not reachable; start it with `docker compose up -d redis`');
    return false;
  }
  return true;
};

test('first visit is new, later visits are not, and visits are counted', async (t) => {
  if (!needsRedis(t)) return;
  const first = await registry.recordVisit('dev-1', { screen: '1x1' });
  const second = await registry.recordVisit('dev-1', { screen: '1x1' });
  assert.equal(first.isNewDevice, true);
  assert.equal(second.isNewDevice, false);
  assert.equal(second.device.visitCount, 2);
});

test('30 simultaneous first visits: exactly one is told "new", count ends at 30', async (t) => {
  if (!needsRedis(t)) return;
  const results = await Promise.all(
    Array.from({ length: 30 }, () => registry.recordVisit('dev-race', {}))
  );
  assert.equal(results.filter((r) => r.isNewDevice).length, 1);
  const device = await registry.findDeviceById('dev-race');
  assert.equal(device.visitCount, 30);
});

test('all device keys get a TTL', async (t) => {
  if (!needsRedis(t)) return;
  await registry.recordVisit('dev-ttl', {});
  await registry.linkUserToDevice('dev-ttl', 'alice');
  const ttl = await redisClient.ttl('device:dev-ttl');
  const linksTtl = await redisClient.ttl('device:dev-ttl:links');
  const eventsTtl = await redisClient.ttl('device:dev-ttl:events');
  for (const value of [ttl, linksTtl, eventsTtl]) {
    assert.ok(value > 0, `expected a positive TTL, got ${value}`);
  }
});

test('visits and activity are logged in order; unknown devices are rejected', async (t) => {
  if (!needsRedis(t)) return;
  assert.equal(await registry.recordActivity('nobody', 'viewed_product'), null);

  await registry.recordVisit('dev-events', {});
  await tick();
  await registry.recordActivity('dev-events', 'viewed_product', { sku: 'A1' });
  await tick();
  await registry.recordActivity('dev-events', 'added_to_cart');

  const events = await registry.getDeviceEvents('dev-events');
  assert.deepEqual(
    events.map((e) => e.action || e.type),
    ['visit', 'viewed_product', 'added_to_cart']
  );
  assert.deepEqual(events[1].details, { sku: 'A1' });
});

test('only the newest events are kept once the cap is reached', async (t) => {
  if (!needsRedis(t)) return;
  await registry.recordVisit('dev-cap', {}); // 1 event
  for (let i = 1; i <= 7; i++) {
    await tick();
    await registry.recordActivity('dev-cap', `action_${i}`);
  }
  const events = await registry.getDeviceEvents('dev-cap');
  assert.equal(events.length, 5); // MAX_EVENTS_PER_DEVICE for this file
  assert.equal(events[events.length - 1].action, 'action_7');
  assert.equal(events[0].action, 'action_3'); // the older ones were trimmed
});

test('linking a user to an unknown device returns null', async (t) => {
  if (!needsRedis(t)) return;
  assert.equal(await registry.linkUserToDevice('missing', 'alice'), null);
});

test('linking the same user twice keeps the original link time', async (t) => {
  if (!needsRedis(t)) return;
  await registry.recordVisit('dev-relink', {});
  const first = await registry.linkUserToDevice('dev-relink', 'alice');
  await tick();
  const second = await registry.linkUserToDevice('dev-relink', 'alice');
  assert.equal(second.linkedUsers.length, 1);
  assert.equal(second.linkedUsers[0].linkedAt, first.linkedUsers[0].linkedAt);
});

test('anonymous activity before signup is credited to the user who signs up', async (t) => {
  if (!needsRedis(t)) return;
  await registry.recordVisit('dev-anon', {});
  await tick();
  await registry.recordActivity('dev-anon', 'viewed_product');
  await tick();
  await registry.linkUserToDevice('dev-anon', 'alice');
  await tick();
  await registry.recordActivity('dev-anon', 'checkout');

  const history = await registry.getUserHistory('alice');
  assert.deepEqual(
    history.events.map((e) => [e.action || e.type, e.attribution]),
    [
      ['visit', 'anonymous_before_signup'],
      ['viewed_product', 'anonymous_before_signup'],
      ['checkout', 'after_signup'],
    ]
  );
  assert.deepEqual(history.summary, { anonymous_before_signup: 2, after_signup: 1 });
});

test('on a shared device, the second user is not handed the anonymous activity', async (t) => {
  if (!needsRedis(t)) return;
  await registry.recordVisit('dev-shared', {});
  await tick();
  await registry.recordActivity('dev-shared', 'viewed_product');
  await tick();
  await registry.linkUserToDevice('dev-shared', 'alice');
  await tick();
  await registry.linkUserToDevice('dev-shared', 'bob');
  await tick();
  await registry.recordActivity('dev-shared', 'later_activity');

  const alice = await registry.getUserHistory('alice');
  const bob = await registry.getUserHistory('bob');

  const labels = (history) => history.events.map((e) => e.attribution);
  assert.deepEqual(labels(alice), [
    'anonymous_before_signup',
    'anonymous_before_signup',
    'ambiguous_shared_device', // after bob linked
  ]);
  assert.deepEqual(labels(bob), [
    'ambiguous_shared_device',
    'ambiguous_shared_device',
    'ambiguous_shared_device',
  ]);
  assert.equal(alice.devices[0].sharedDevice, true);
});

test('a user\'s history spans all their devices in time order', async (t) => {
  if (!needsRedis(t)) return;
  await registry.recordVisit('phone', {});
  await tick();
  await registry.recordVisit('laptop', {});
  await tick();
  await registry.linkUserToDevice('phone', 'alice');
  await registry.linkUserToDevice('laptop', 'alice');

  const history = await registry.getUserHistory('alice');
  assert.deepEqual(history.devices.map((d) => d.deviceId).sort(), ['laptop', 'phone']);
  assert.deepEqual(history.events.map((e) => e.deviceId), ['phone', 'laptop']);
  assert.equal(history.events.every((e) => e.attribution === 'anonymous_before_signup'), true);
});

test('unknown users have no devices and no history', async (t) => {
  if (!needsRedis(t)) return;
  assert.deepEqual(await registry.getUserDevices('ghost'), []);
  const history = await registry.getUserHistory('ghost');
  assert.deepEqual(history.devices, []);
  assert.deepEqual(history.events, []);
});

test('expired devices drop out of a user\'s device list and are cleaned from the index', async (t) => {
  if (!needsRedis(t)) return;
  await registry.recordVisit('dev-gone', {});
  await registry.linkUserToDevice('dev-gone', 'alice');
  await redisClient.del('device:dev-gone'); // what TTL expiry does to the device key

  assert.deepEqual(await registry.getUserDevices('alice'), []);
  assert.equal(await redisClient.sCard('user:alice:devices'), 0);
});
