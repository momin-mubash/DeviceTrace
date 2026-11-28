// services/deviceRegistry.js
//
// Storage layer, backed by Redis. Every function is async, so callers must
// `await` them.
//
// How data is laid out in Redis:
//
//   device:<deviceId>          HASH  -> deviceId, firstSeenAt, lastSeenAt,
//                                       visitCount, rawSignals (JSON string)
//   device:<deviceId>:links    HASH  -> userId -> ISO time that user was
//                                       linked to this device
//   device:<deviceId>:events   LIST  -> JSON activity events, oldest first,
//                                       capped at maxEventsPerDevice
//   user:<userId>:devices      SET   -> deviceIds this user has been linked
//                                       to (reverse lookup)
//   devices:index              SET   -> every deviceId we know about, so we
//                                       can list devices without scanning
//                                       the whole keyspace
//
// The three device:* keys share a TTL that resets on activity, so devices
// that stop showing up are removed automatically. The user:* sets have no
// TTL of their own; stale deviceIds in them are cleaned out lazily the next
// time that user's devices are looked up.

const { redisClient } = require('./redisClient');
const { deviceTtlSeconds, maxEventsPerDevice } = require('../config/environment');
const { attributeEvent } = require('./attribution');

const DEVICE_INDEX_KEY = 'devices:index';

const deviceKey = (deviceId) => `device:${deviceId}`;
const deviceLinksKey = (deviceId) => `device:${deviceId}:links`;
const deviceEventsKey = (deviceId) => `device:${deviceId}:events`;
const userDevicesKey = (userId) => `user:${userId}:devices`;

// Adds the commands that keep a device's three keys alive to a MULTI batch.
function refreshDeviceTtl(multi, deviceId) {
  return multi
    .expire(deviceKey(deviceId), deviceTtlSeconds)
    .expire(deviceLinksKey(deviceId), deviceTtlSeconds) // no-op until someone is linked
    .expire(deviceEventsKey(deviceId), deviceTtlSeconds);
}

// Adds "append this event, keep only the newest N" to a MULTI batch.
function appendEvent(multi, deviceId, event) {
  return multi
    .rPush(deviceEventsKey(deviceId), JSON.stringify(event))
    .lTrim(deviceEventsKey(deviceId), -maxEventsPerDevice, -1);
}

/**
 * Fetch a single device by its fingerprint hash.
 * Returns null if it was never seen (or has expired).
 */
async function findDeviceById(deviceId) {
  const [fields, links] = await Promise.all([
    redisClient.hGetAll(deviceKey(deviceId)),
    redisClient.hGetAll(deviceLinksKey(deviceId)),
  ]);

  // hGetAll returns an empty object when the key doesn't exist
  if (Object.keys(fields).length === 0) return null;

  const linkedUsers = Object.entries(links)
    .map(([userId, linkedAt]) => ({ userId, linkedAt }))
    .sort((a, b) => a.linkedAt.localeCompare(b.linkedAt));

  return {
    deviceId: fields.deviceId,
    firstSeenAt: fields.firstSeenAt,
    lastSeenAt: fields.lastSeenAt,
    visitCount: Number(fields.visitCount), // Redis stores everything as strings
    linkedUserIds: linkedUsers.map((link) => link.userId),
    linkedUsers,
    rawSignals: JSON.parse(fields.rawSignals || '{}'),
  };
}

/**
 * Record that a deviceId was just seen. Creates the record on first sight,
 * otherwise updates lastSeenAt and bumps visitCount. Also logs a "visit"
 * event so there is activity to attribute later.
 * Returns { device, isNewDevice }.
 */
async function recordVisit(deviceId, rawSignals = {}) {
  const key = deviceKey(deviceId);
  const now = new Date().toISOString();

  // HSETNX = "set this field only if it doesn't exist yet". It returns true
  // for exactly one caller even if two requests arrive at the same moment,
  // so it's a race-safe way to decide "is this device new?".
  const isNewDevice = Boolean(await redisClient.hSetNX(key, 'firstSeenAt', now));

  // MULTI/EXEC sends these commands as one atomic batch.
  const multi = redisClient
    .multi()
    .hSet(key, {
      deviceId,
      lastSeenAt: now,
      rawSignals: JSON.stringify(rawSignals || {}),
    })
    .hIncrBy(key, 'visitCount', 1) // creates the field at 0 if missing, so first visit = 1
    .sAdd(DEVICE_INDEX_KEY, deviceId);

  appendEvent(multi, deviceId, { type: 'visit', at: now });
  refreshDeviceTtl(multi, deviceId);
  await multi.exec();

  const device = await findDeviceById(deviceId);
  return { device, isNewDevice };
}

/**
 * Log something a visitor did on a device (e.g. "viewed_product").
 * Returns the stored event, or null if the device doesn't exist.
 */
async function recordActivity(deviceId, action, details = null) {
  const exists = await redisClient.exists(deviceKey(deviceId));
  if (!exists) return null;

  const event = { type: 'activity', action, at: new Date().toISOString() };
  if (details) event.details = details;

  const multi = redisClient.multi();
  appendEvent(multi, deviceId, event);
  refreshDeviceTtl(multi, deviceId);
  await multi.exec();

  return event;
}

/**
 * Return the most recent events for a device, oldest first.
 */
async function getDeviceEvents(deviceId, limit = maxEventsPerDevice) {
  const raw = await redisClient.lRange(deviceEventsKey(deviceId), -limit, -1);
  return raw
    .map((item) => JSON.parse(item))
    .sort((a, b) => a.at.localeCompare(b.at)); // concurrent requests can land slightly out of order
}

/**
 * Link a user account to a device (multi-user-per-device) and remember when.
 * Linking the same user again keeps the original link time.
 * Returns the updated device, or null if the device doesn't exist.
 */
async function linkUserToDevice(deviceId, userId) {
  const exists = await redisClient.exists(deviceKey(deviceId));
  if (!exists) return null;

  const now = new Date().toISOString();
  const userKey = String(userId);

  // HSETNX again: the first link time wins, so re-linking can't move the
  // "signed up at" boundary that attribution depends on.
  await redisClient
    .multi()
    .hSetNX(deviceLinksKey(deviceId), userKey, now)
    .sAdd(userDevicesKey(userKey), deviceId)
    .expire(deviceLinksKey(deviceId), deviceTtlSeconds)
    .exec();

  return findDeviceById(deviceId);
}

/**
 * Every device a user has been linked to, with what that user's link looks
 * like on each one. Returns [] for an unknown user.
 */
async function getUserDevices(userId) {
  const userKey = String(userId);
  const deviceIds = await redisClient.sMembers(userDevicesKey(userKey));
  const devices = await Promise.all(deviceIds.map(findDeviceById));

  const result = [];
  const staleIds = [];

  devices.forEach((device, i) => {
    const link = device && device.linkedUsers.find((l) => l.userId === userKey);
    if (!link) {
      staleIds.push(deviceIds[i]); // device expired, or the link did
      return;
    }
    result.push({
      deviceId: device.deviceId,
      linkedAt: link.linkedAt,
      sharedDevice: device.linkedUsers.length > 1,
      firstSeenAt: device.firstSeenAt,
      lastSeenAt: device.lastSeenAt,
      visitCount: device.visitCount,
      linkedUsers: device.linkedUsers,
    });
  });

  if (staleIds.length > 0) {
    await redisClient.sRem(userDevicesKey(userKey), staleIds);
  }

  return result.sort((a, b) => a.linkedAt.localeCompare(b.linkedAt));
}

/**
 * Everything the service knows about a user across all their devices as one
 * timeline, with each event labelled by how confidently it belongs to them
 * (see services/attribution.js).
 */
async function getUserHistory(userId) {
  const userKey = String(userId);
  const devices = await getUserDevices(userKey);

  const eventLists = await Promise.all(
    devices.map((device) => getDeviceEvents(device.deviceId))
  );

  const events = [];
  devices.forEach((device, i) => {
    for (const event of eventLists[i]) {
      events.push({
        ...event,
        deviceId: device.deviceId,
        attribution: attributeEvent(event, userKey, device.linkedUsers),
      });
    }
  });
  events.sort((a, b) => a.at.localeCompare(b.at));

  const summary = {};
  for (const event of events) {
    summary[event.attribution] = (summary[event.attribution] || 0) + 1;
  }

  return {
    userId: userKey,
    devices: devices.map(({ linkedUsers, ...rest }) => rest),
    events,
    summary,
  };
}

/**
 * Return every device currently stored.
 */
async function listAllDevices() {
  const deviceIds = await redisClient.sMembers(DEVICE_INDEX_KEY);
  const devices = await Promise.all(deviceIds.map(findDeviceById));

  // Devices whose records expired are still in the index; drop them now.
  const expiredIds = deviceIds.filter((_, i) => devices[i] === null);
  if (expiredIds.length > 0) {
    await redisClient.sRem(DEVICE_INDEX_KEY, expiredIds);
  }

  return devices.filter(Boolean);
}

module.exports = {
  findDeviceById,
  recordVisit,
  recordActivity,
  getDeviceEvents,
  linkUserToDevice,
  getUserDevices,
  getUserHistory,
  listAllDevices,
};
