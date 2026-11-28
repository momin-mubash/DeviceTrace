// routes/userHistory.js
//
// Read-only endpoints that answer questions about a user: which devices have
// they used, and what activity can be credited to them, including what they
// did anonymously before they signed up.

const express = require('express');
const router = express.Router();
const deviceRegistry = require('../services/deviceRegistry');
const asyncHandler = require('./asyncHandler');

// GET /api/users/:userId/devices
router.get(
  '/:userId/devices',
  asyncHandler(async (req, res) => {
    const devices = await deviceRegistry.getUserDevices(req.params.userId);
    if (devices.length === 0) {
      return res.status(404).json({ error: 'No devices found for this userId.' });
    }
    return res.status(200).json({ userId: req.params.userId, devices });
  })
);

// GET /api/users/:userId/history
// One timeline across all of the user's devices. Each event carries an
// `attribution` label saying how confidently it belongs to this user.
router.get(
  '/:userId/history',
  asyncHandler(async (req, res) => {
    const history = await deviceRegistry.getUserHistory(req.params.userId);
    if (history.devices.length === 0) {
      return res.status(404).json({ error: 'No devices found for this userId.' });
    }
    return res.status(200).json(history);
  })
);

module.exports = router;
