// routes/deviceIdentification.js
//
// API endpoints for identifying and linking devices. Routes only handle
// HTTP concerns (read request, validate, respond); storage lives in
// services/deviceRegistry.js.

const express = require('express');
const router = express.Router();
const deviceRegistry = require('../services/deviceRegistry');
const asyncHandler = require('./asyncHandler');

const MAX_ACTION_LENGTH = 100;
const MAX_DETAILS_JSON_LENGTH = 1000;

// POST /api/devices/identify
router.post(
  '/identify',
  asyncHandler(async (req, res) => {
    const { deviceId, signals } = req.body;

    if (!deviceId || typeof deviceId !== 'string') {
      return res.status(400).json({
        error: 'deviceId is required and must be a string (the SHA-256 hash computed client-side).',
      });
    }

    const { device, isNewDevice } = await deviceRegistry.recordVisit(deviceId, signals);

    return res.status(200).json({
      deviceId: device.deviceId,
      isNewDevice,
      firstSeenAt: device.firstSeenAt,
      lastSeenAt: device.lastSeenAt,
      visitCount: device.visitCount,
    });
  })
);

// POST /api/devices/activity
// Logs something a visitor did (e.g. "viewed_product"). This is the activity
// that gets credited to a user later, if that user links to this device.
router.post(
  '/activity',
  asyncHandler(async (req, res) => {
    const { deviceId, action, details } = req.body;

    if (!deviceId || typeof deviceId !== 'string') {
      return res.status(400).json({ error: 'deviceId is required and must be a string.' });
    }
    if (typeof action !== 'string' || action.trim() === '' || action.length > MAX_ACTION_LENGTH) {
      return res.status(400).json({
        error: `action is required and must be a non-empty string of at most ${MAX_ACTION_LENGTH} characters.`,
      });
    }
    if (details !== undefined && details !== null) {
      const isPlainObject = typeof details === 'object' && !Array.isArray(details);
      if (!isPlainObject || JSON.stringify(details).length > MAX_DETAILS_JSON_LENGTH) {
        return res.status(400).json({
          error: `details must be an object no larger than ${MAX_DETAILS_JSON_LENGTH} characters as JSON.`,
        });
      }
    }

    const event = await deviceRegistry.recordActivity(deviceId, action.trim(), details);

    if (!event) {
      return res.status(404).json({ error: 'No device found for this deviceId. Call /identify first.' });
    }

    return res.status(201).json(event);
  })
);

// POST /api/devices/link-user
router.post(
  '/link-user',
  asyncHandler(async (req, res) => {
    const { deviceId, userId } = req.body;

    if (!deviceId || !userId) {
      return res.status(400).json({ error: 'Both deviceId and userId are required.' });
    }

    const device = await deviceRegistry.linkUserToDevice(deviceId, userId);

    if (!device) {
      return res.status(404).json({ error: 'No device found for this deviceId. Call /identify first.' });
    }

    return res.status(200).json(device);
  })
);

// GET /api/devices/:deviceId/events
router.get(
  '/:deviceId/events',
  asyncHandler(async (req, res) => {
    const device = await deviceRegistry.findDeviceById(req.params.deviceId);
    if (!device) {
      return res.status(404).json({ error: 'No record found for this deviceId.' });
    }
    return res.status(200).json(await deviceRegistry.getDeviceEvents(req.params.deviceId));
  })
);

// GET /api/devices/:deviceId
router.get(
  '/:deviceId',
  asyncHandler(async (req, res) => {
    const device = await deviceRegistry.findDeviceById(req.params.deviceId);
    if (!device) {
      return res.status(404).json({ error: 'No record found for this deviceId.' });
    }
    return res.status(200).json(device);
  })
);

module.exports = router;
