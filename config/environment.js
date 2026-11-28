// config/environment.js
//
// Centralizes environment-dependent settings in one place, so the rest of
// the app never reads process.env directly.

const NINETY_DAYS_IN_SECONDS = 60 * 60 * 24 * 90;

module.exports = {
  port: process.env.PORT || 3000,

  // Where Redis is running. Default matches `docker compose up -d redis`.
  redisUrl: process.env.REDIS_URL || 'redis://localhost:6380',

  // A device record expires if it isn't seen for this long. Every visit
  // resets the countdown, so only inactive devices disappear.
  deviceTtlSeconds: Number(process.env.DEVICE_TTL_SECONDS) || NINETY_DAYS_IN_SECONDS,

  // Each device keeps only its newest N activity events, so one very busy
  // device can't grow without limit.
  maxEventsPerDevice: Number(process.env.MAX_EVENTS_PER_DEVICE) || 500,
};
