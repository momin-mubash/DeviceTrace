// test/attribution.test.js
//
// Tests for the attribution rules. No Redis needed: attributeEvent is a pure
// function, so these run anywhere with `npm test`.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  attributeEvent,
  ANONYMOUS_BEFORE_SIGNUP,
  AFTER_SIGNUP,
  AMBIGUOUS_SHARED_DEVICE,
} = require('../services/attribution');

const at = (second) => ({ at: `2026-01-01T00:00:${String(second).padStart(2, '0')}.000Z` });
const link = (userId, second) => ({ userId, linkedAt: at(second).at });

test('returns null for a user who was never linked to the device', () => {
  assert.equal(attributeEvent(at(5), 'carol', [link('alice', 10)]), null);
});

test('sole user: activity before signup is anonymous, after is after_signup', () => {
  const links = [link('alice', 10)];
  assert.equal(attributeEvent(at(3), 'alice', links), ANONYMOUS_BEFORE_SIGNUP);
  assert.equal(attributeEvent(at(15), 'alice', links), AFTER_SIGNUP);
});

test('an event at the exact moment of linking counts as after signup', () => {
  assert.equal(attributeEvent(at(10), 'alice', [link('alice', 10)]), AFTER_SIGNUP);
});

test('two users: the first to link gets the anonymous activity before their link', () => {
  const links = [link('alice', 10), link('bob', 20)];
  assert.equal(attributeEvent(at(3), 'alice', links), ANONYMOUS_BEFORE_SIGNUP);
});

test('two users: the second to link does not get the anonymous activity', () => {
  const links = [link('alice', 10), link('bob', 20)];
  // before anyone linked: alice has the earlier claim
  assert.equal(attributeEvent(at(3), 'bob', links), AMBIGUOUS_SHARED_DEVICE);
  // after alice linked but before bob did
  assert.equal(attributeEvent(at(15), 'bob', links), AMBIGUOUS_SHARED_DEVICE);
});

test('two users: activity once both are linked is ambiguous for both', () => {
  const links = [link('alice', 10), link('bob', 20)];
  assert.equal(attributeEvent(at(25), 'alice', links), AMBIGUOUS_SHARED_DEVICE);
  assert.equal(attributeEvent(at(25), 'bob', links), AMBIGUOUS_SHARED_DEVICE);
});

test('an event at the exact moment another user linked is treated as shared', () => {
  const links = [link('alice', 10), link('bob', 20)];
  assert.equal(attributeEvent(at(20), 'alice', links), AMBIGUOUS_SHARED_DEVICE);
});

test('two users: alice keeps activity between her link and bob\'s as after_signup', () => {
  const links = [link('alice', 10), link('bob', 20)];
  assert.equal(attributeEvent(at(15), 'alice', links), AFTER_SIGNUP);
});
