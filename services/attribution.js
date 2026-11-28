// services/attribution.js
//
// Pure logic, no Redis: decides whether an activity event on a device can be
// credited to a particular user. Kept separate so the rules can be tested on
// their own.
//
// The idea: before anyone logs in, a device's activity is anonymous. When a
// user is linked to that device, the anonymous activity before the link can
// reasonably be credited to them ("identity stitching"). That only holds
// while the device belongs to one person, so whenever other users are
// involved the answer is "ambiguous" instead of a guess.
//
// Labels returned by attributeEvent():
//
//   anonymous_before_signup   happened before any user was linked, and this
//                             user was the first to link, so it's theirs
//   after_signup              happened after this user linked, and nobody
//                             else had linked to the device by then
//   ambiguous_shared_device   someone else was linked by then, or someone
//                             else linked first and has the earlier claim

const ANONYMOUS_BEFORE_SIGNUP = 'anonymous_before_signup';
const AFTER_SIGNUP = 'after_signup';
const AMBIGUOUS_SHARED_DEVICE = 'ambiguous_shared_device';

/**
 * @param {{ at: string }} event       ISO timestamp of the event
 * @param {string} userId              the user we are building history for
 * @param {{ userId: string, linkedAt: string }[]} links
 *        every user linked to the device, with the time each one linked
 * @returns {string|null} one of the labels above, or null if this user was
 *          never linked to the device
 */
function attributeEvent(event, userId, links) {
  const mine = links.find((link) => link.userId === userId);
  if (!mine) return null;

  const others = links.filter((link) => link.userId !== userId);

  // Another user was already on the device when this happened.
  if (others.some((other) => other.linkedAt <= event.at)) {
    return AMBIGUOUS_SHARED_DEVICE;
  }

  // From here, nobody else had linked yet at the time of the event.
  if (event.at < mine.linkedAt) {
    // Anonymous activity goes to whoever linked first. If someone else
    // linked before this user, they have the earlier claim.
    const linkedFirst = others.every((other) => mine.linkedAt <= other.linkedAt);
    return linkedFirst ? ANONYMOUS_BEFORE_SIGNUP : AMBIGUOUS_SHARED_DEVICE;
  }

  return AFTER_SIGNUP;
}

module.exports = {
  attributeEvent,
  ANONYMOUS_BEFORE_SIGNUP,
  AFTER_SIGNUP,
  AMBIGUOUS_SHARED_DEVICE,
};
