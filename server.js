// server.js
//
// Entry point for devicetrace. Wires together config, Redis, middleware
// and routes, then starts listening. No business logic lives here.

const express = require('express');
const path = require('path');
const { port } = require('./config/environment');
const { connectRedis, disconnectRedis, redisClient } = require('./services/redisClient');
const deviceIdentificationRoutes = require('./routes/deviceIdentification');
const userHistoryRoutes = require('./routes/userHistory');
const deviceRegistry = require('./services/deviceRegistry');

const app = express();

app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'demo.html'));
});

app.use('/api/devices', deviceIdentificationRoutes);
app.use('/api/users', userHistoryRoutes);

// GET /api/devices — every device seen so far
app.get('/api/devices', async (req, res, next) => {
  try {
    res.status(200).json(await deviceRegistry.listAllDevices());
  } catch (err) {
    next(err);
  }
});

// GET /health — also reports whether Redis is reachable
app.get('/health', async (req, res) => {
  try {
    await redisClient.ping();
    res.status(200).json({ status: 'ok', redis: 'up' });
  } catch {
    res.status(503).json({ status: 'degraded', redis: 'down' });
  }
});

// Error handler: receives anything passed to next(err) from routes
app.use((err, req, res, next) => {
  console.error('[server] unhandled error:', err);
  res.status(500).json({ error: 'Internal server error.' });
});

async function start() {
  await connectRedis(); // don't accept traffic until storage is ready
  const server = app.listen(port, () => {
    console.log(`devicetrace server running at http://localhost:${port}`);
  });

  // Close the HTTP server and the Redis connection cleanly on Ctrl+C
  const shutdown = async () => {
    server.close();
    await disconnectRedis();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

start().catch((err) => {
  console.error('Failed to start devicetrace:', err.message);
  process.exit(1);
});
