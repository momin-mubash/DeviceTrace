// public/fingerprintCollector.js
//
// Runs in the browser (not on the server). Its job: look at a handful of
// signals the browser exposes about itself, combine them into one string,
// and hash that string into a short, stable ID — the "fingerprint".
//
// The idea: none of these signals alone uniquely identifies a device, but
// combined, they're specific enough that the same physical browser keeps
// producing the same hash across visits, while a different browser or
// device produces a different one — without needing cookies at all.

// --- Individual signal collectors -------------------------------------

function getScreenSignal() {
  return `${screen.width}x${screen.height}x${screen.colorDepth}`;
}

function getTimezoneSignal() {
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}

function getLanguageSignal() {
  return navigator.language + '|' + (navigator.languages || []).join(',');
}

function getPlatformSignal() {
  return navigator.platform || 'unknown';
}

function getHardwareSignal() {
  return `cores:${navigator.hardwareConcurrency || 'na'}|mem:${navigator.deviceMemory || 'na'}`;
}

// Canvas fingerprinting: draw identical shapes/text every time. Tiny
// differences in how each machine's GPU and font rendering draw those
// exact pixels mean different devices produce different image data —
// even though the drawing instructions are identical.
function getCanvasSignal() {
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  canvas.width = 220;
  canvas.height = 30;

  ctx.textBaseline = 'top';
  ctx.font = "14px 'Arial'";
  ctx.fillStyle = '#f60';
  ctx.fillRect(0, 0, 100, 20);
  ctx.fillStyle = '#069';
  ctx.fillText('devicetrace-probe', 2, 2);
  ctx.fillStyle = 'rgba(102, 204, 0, 0.7)';
  ctx.fillText('devicetrace-probe', 4, 4);

  return canvas.toDataURL();
}

// WebGL fingerprinting: asks the GPU to identify its vendor/renderer.
// This varies by graphics card and driver, giving another strong signal.
function getWebglSignal() {
  try {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl') || canvas.getContext('experimental-webgl');
    if (!gl) return 'no-webgl';
    const debugInfo = gl.getExtension('WEBGL_debug_renderer_info');
    if (!debugInfo) return 'no-debug-info';
    const vendor = gl.getParameter(debugInfo.UNMASKED_VENDOR_WEBGL);
    const renderer = gl.getParameter(debugInfo.UNMASKED_RENDERER_WEBGL);
    return `${vendor}~${renderer}`;
  } catch (e) {
    return 'webgl-error';
  }
}

// --- Combine + hash -----------------------------------------------------

function collectSignals() {
  return {
    screen: getScreenSignal(),
    timezone: getTimezoneSignal(),
    language: getLanguageSignal(),
    platform: getPlatformSignal(),
    hardware: getHardwareSignal(),
    canvas: getCanvasSignal(),
    webgl: getWebglSignal(),
  };
}

// Uses the browser's built-in SubtleCrypto API — no external library
// needed — to turn the combined signal string into a SHA-256 hash.
async function hashSignals(signals) {
  const encoder = new TextEncoder();
  const data = encoder.encode(JSON.stringify(signals));
  const hashBuffer = await crypto.subtle.digest('SHA-256', data);
  const hashArray = Array.from(new Uint8Array(hashBuffer));
  return hashArray.map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

// --- Public API used by demo.html ---------------------------------------

/**
 * Full flow: collect signals, hash them into a deviceId, and POST that to
 * the server's /api/devices/identify endpoint. Returns whatever the
 * server responds with (isNewDevice, visitCount, etc).
 */
async function identifyThisDevice() {
  const signals = collectSignals();
  const deviceId = await hashSignals(signals);

  const response = await fetch('/api/devices/identify', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ deviceId, signals }),
  });

  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw new Error(body.error || `Request failed with status ${response.status}`);
  }

  return response.json();
}

/**
 * Logs something the visitor did on this device (e.g. "viewed_product").
 * Call identifyThisDevice() first so the server knows the device exists.
 * If this visitor later signs up, this activity can be credited to them.
 */
async function recordActivityOnThisDevice(action, details) {
  const signals = collectSignals();
  const deviceId = await hashSignals(signals);

  const response = await fetch('/api/devices/activity', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ deviceId, action, details }),
  });

  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw new Error(body.error || `Request failed with status ${response.status}`);
  }

  return response.json();
}

/**
 * Links a userId to the current device's fingerprint. Call this right
 * after a (simulated) login to demonstrate the multi-user-per-device
 * linking feature.
 */
async function linkCurrentDeviceToUser(userId) {
  const signals = collectSignals();
  const deviceId = await hashSignals(signals);

  const response = await fetch('/api/devices/link-user', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ deviceId, userId }),
  });

  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw new Error(body.error || `Request failed with status ${response.status}`);
  }

  return response.json();
}
