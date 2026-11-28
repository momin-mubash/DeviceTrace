// services/redisClient.js
//
// Creates ONE shared Redis connection for the whole app. Every file that
// needs Redis imports this instead of opening its own connection.

const { createClient } = require('redis');
const { redisUrl } = require('../config/environment');

const redisClient = createClient({
  url: redisUrl,
  // By default, commands sent while Redis is unreachable wait in a queue,
  // so API requests hang. This makes them fail immediately instead, and
  // our error handler returns a clean 500 / 503.
  disableOfflineQueue: true,
});

// Without this listener, a Redis connection error would crash Node with
// an unhandled 'error' event. node-redis reconnects on its own.
redisClient.on('error', (err) => console.error('[redis] error:', err.message));
redisClient.on('ready', () => console.log('[redis] connected'));

async function connectRedis() {
  if (!redisClient.isOpen) {
    await redisClient.connect();
  }
}

async function disconnectRedis() {
  if (redisClient.isOpen) {
    await redisClient.quit();
  }
}

module.exports = { redisClient, connectRedis, disconnectRedis };
