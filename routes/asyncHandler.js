// routes/asyncHandler.js
//
// Express 4 does not catch errors thrown inside async handlers on its own.
// This wrapper forwards any rejected promise to Express's error handler
// (defined in server.js), so a Redis failure returns a 500 instead of
// leaving the request hanging.

const asyncHandler = (handler) => (req, res, next) =>
  Promise.resolve(handler(req, res, next)).catch(next);

module.exports = asyncHandler;
