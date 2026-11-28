# devicetrace

A small Node/Express and Redis service that recognizes returning browsers without cookies, keeps track of which user accounts have used which devices, and connects what someone did anonymously to the account they later sign up with.

This is a personal project. I built it to work through a problem I'd run into before, and I'm putting it up so the design is easy to read. It isn't packaged to be installed and used as-is (more on that near the bottom).

## Why I built it

During an internship I worked on device tracking for an e-commerce backend, and two things stuck with me. The first is how easy it is to assume one device means one person. It doesn't. A family shares a laptop, someone logs in from their phone and their office machine, a guest uses a friend's computer. If your data model says "a device belongs to a user," it's wrong the first time any of that happens, and it's painful to fix once real data is sitting in it.

The second is the moment someone signs up. Before that they were a stranger who browsed, looked at products and filled a cart. After it they're a person with an account, and you'd like the first part of that story to belong to them instead of vanishing.

So I rebuilt the idea from scratch in a different stack (Node and Redis instead of Django and Postgres), kept it small, and focused on those two problems. None of the original code is in here.

## What it does

When a page loads, a script in the browser looks at a handful of things the browser already exposes about itself: screen size and color depth, timezone, language settings, platform, CPU core count and device memory, how the canvas draws a fixed bit of text and shapes, and what the GPU says about itself through WebGL. Any one of those is common. Together they tend to be specific enough that the same browser on the same machine produces the same result every time, and a different one doesn't.

The script hashes all of that into a single SHA-256 string, the device ID, and sends it to the server. The server checks whether it's seen that ID before, counts the visit, and keeps a short log of what happens on that device: the visit itself, plus any activity the site reports, like `viewed_product` or `added_to_cart`.

When someone signs up or logs in, the app tells the server "this user is on this device," and the server records when. From then on you can ask two things. Which devices has this user used? And what has this user done, across all of them, including what happened on those devices before they had an account?

That second answer is a timeline where every event carries a label:

```
visit             anonymous_before_signup
viewed_product    anonymous_before_signup
added_to_cart     anonymous_before_signup
checkout          after_signup
```

The first three happened while the visitor was anonymous. The fourth happened after they signed up. The labels exist because that isn't always so clear.

## When it can't be sure

Crediting anonymous activity to a user only makes sense if the device belongs to one person. On a shared laptop, whoever logs in first isn't necessarily whoever was browsing earlier. So the rules are conservative:

- If the user was the first to link to the device, activity from before any link is credited to them (`anonymous_before_signup`).
- If they're the only one linked at the time, activity after their link is `after_signup`.
- If another user was already linked when something happened, or someone else linked first and has the earlier claim, the event is labelled `ambiguous_shared_device` and nobody is handed it.

I'd rather return "ambiguous" than guess. The rules live in one small file, `services/attribution.js`, which doesn't touch Redis at all, so they're easy to read and to test.

## How it fits together

```
public/fingerprintCollector.js   runs in the browser: collect signals, hash them, call the API
public/demo.html                 a throwaway page to click through the whole flow
routes/deviceIdentification.js   endpoints for identifying, logging activity, and linking users
routes/userHistory.js            endpoints for a user's devices and history
services/deviceRegistry.js       everything that touches Redis
services/attribution.js          the crediting rules above (pure functions)
services/redisClient.js          the one shared Redis connection
config/environment.js            port, Redis URL, device lifetime, event cap
server.js                        wires it together and starts listening
test/                            the automated tests
```

The endpoints:

- `POST /api/devices/identify` takes a device ID and returns whether it's new, plus first seen, last seen and visit count
- `POST /api/devices/activity` logs something the visitor did on a device
- `POST /api/devices/link-user` links a user to a device and records when
- `GET /api/devices/:deviceId` returns one device
- `GET /api/devices/:deviceId/events` returns its activity log
- `GET /api/devices` returns all devices
- `GET /api/users/:userId/devices` returns the devices a user has used
- `GET /api/users/:userId/history` returns the labelled timeline
- `GET /health` also checks that Redis is reachable

Routes only deal with HTTP. They never touch Redis directly, they call functions in `deviceRegistry.js`. That file started as a plain in-memory object so I could get the API working first, and swapping in Redis later meant rewriting one file and nothing else.

## Redis layout

| Key | Type | Holds |
|---|---|---|
| `device:<id>` | hash | first and last seen, visit count, raw signals |
| `device:<id>:links` | hash | user ID to the time that user was linked |
| `device:<id>:events` | list | the activity log, newest 500 events |
| `user:<id>:devices` | set | device IDs the user has been linked to |
| `devices:index` | set | every known device ID |

The three `device:` keys share a 90-day expiry that resets whenever the device is active, so a device that stops showing up disappears by itself. The `user:` sets don't expire on their own. When one is read, any device IDs in it that have expired get removed.

## Decisions I'd defend

**Users are stored with a link time, not just as a list.** Crediting anything to someone requires knowing when they signed up. The first link time wins, so linking the same user again can't move the boundary that everything else depends on. That's a Redis `HSETNX`, which sets a field only if it doesn't exist yet.

**Deciding if a device is new also uses `HSETNX`.** My first instinct was to read the record, see it's missing, then write it. With two requests for a brand-new device arriving at the same moment, both can read "missing" and both think they're first. `HSETNX` tells you whether it actually set the field, so exactly one caller wins. There's a test that fires 30 simultaneous first visits: one is told "new" and the visit count ends at exactly 30.

**Ambiguity is a result, not an error.** A shared device is a normal situation, so the API answers "ambiguous" for those events instead of failing or guessing.

**There are index sets so nothing needs `KEYS`.** `KEYS device:*` walks the whole keyspace and blocks Redis while it does. Keeping a set of device IDs, and a reverse set per user, means lookups cost about as much as the number of items involved.

**The event log is capped.** Each device keeps its newest 500 events, trimmed on every write, so one very busy device can't grow without limit.

**When Redis is down, requests fail fast.** The Redis client's default is to queue commands while it's disconnected, which means API calls just hang. I turned that off, so a request gets a quick 500 and `/health` returns 503. When Redis comes back, the server recovers without a restart.

**The hash is computed in the browser.** The server doesn't need to know how a fingerprint is made, only that it's a string. The signals can change over time without touching the API.

## What it doesn't do

I want to be straight about this, because it's what separates a project from a product.

- There's no authentication. Anyone who can reach the server can write to it, including logging activity or linking made-up users to a device.
- No CORS configuration and no rate limiting.
- Matching is exact. If a browser update changes how the canvas renders, a known device shows up as a new one. Scoring partial matches would be the next thing I'd build.
- Crediting activity is a heuristic. If the first person to log in on a laptop isn't who browsed anonymously earlier, it credits the wrong person. It also can't connect activity across devices until the user links each one.
- It only knows what the site reports. Nothing is captured automatically beyond the visit.
- Browser fingerprints aren't unique and they aren't proof of identity. Two identical machines can produce the same hash. Treat the result as a hint.
- Fingerprinting generally counts as personal data processing, and in places like the EU it needs the user's consent. This project doesn't handle that.

## Tests

`npm test` runs 20 tests with Node's built-in test runner, no extra dependencies. Eight cover the crediting rules, including the boundary cases (an event at the exact moment someone links, the second user on a shared device). Twelve run against a real Redis: concurrent first visits, link times that don't move, the event cap, TTLs, expired devices dropping out, and the full "anonymous before signup" scenario for one user and for a shared device.

The Redis tests use database 15 and refuse to run against database 0, because they flush it. If Redis isn't running they skip rather than fail. I checked the Redis-down behavior by hand rather than in a test.

## Running it locally

If you want to poke at it, you need Node and Docker.

```
docker compose up -d redis
npm install
npm start
```

Then open http://localhost:3000. The demo page walks through it in order: identify the device, record a couple of anonymous actions, sign a user up, and look at their timeline. The compose file puts Redis on port 6380 so it doesn't collide with one you might already have on 6379. Settings can be overridden with `PORT`, `REDIS_URL`, `DEVICE_TTL_SECONDS` and `MAX_EVENTS_PER_DEVICE`.

## Stack

Node.js, Express 4, Redis 7 (via the `redis` client), plain browser JavaScript with the built-in Web Crypto API, Docker Compose for local Redis, and `node:test` for tests.
