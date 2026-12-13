# Changelog

## 2026-12-13 (settings file import)

- Importing a settings file no longer fails on invalid values: the file loads (missing values get their defaults), the
  problems are marked on the fields and tabs like any other input, and saving waits until they are fixed. Values of the
  wrong kind (e.g. text where a list belongs) fall back to the default and are named in the import message.

## 2026-12-01 (map and geo-dare places)

- Distances: one box without a unit switch – m below 1000 m, km from 1000 m, also while typing (`800 m` / `2 km` can be
  typed).
- Durations: no "d h:mm" hint; above 24 h shown as "1d 02:30".
- Map: the selected zone / checkpoint / dare place has a 🗑 on its edge below the ◇ – one tap deletes it.
- Log only: starts empty with a placeholder.
- Geo dares: places by tapping the map or by a fast name search (Photon); loading whole categories stays optional.
- Map: the selected zone has its size handle ◇ and 🗑 on its line, at every zoom (tapping a zone or its ● selects).
- Missions tab map: zones hidden (optionally shown – resizable and deletable, not movable); dare places move, resize
  (own radius) and delete.
- Links to the user guide work on the local dev server too (they open the published guide there).
- Required zones, stay inside: *inside for N minutes* during a window → consequences (e.g. unfreeze), global and per
  zone, once per window.
- Missions: *Guide by toy* is always selectable – ticking it switches on toy control; switching toys off unticks it.
- ❄️ Freeze *until leaving the zone* – for a forbidden zone also until its forbidden time ends; a duration is then "at the
  latest".
- Settings file: export / import as two icons in the page header (text on hover) instead of the bar at the bottom.
- ntfy setup: *Copy topic*; on iPhone no *Open in ntfy* button / QR code (`ntfy://` links are Android-only) but "＋ →
  paste" steps; the QR code now holds the `ntfy://` link (opens the Android app).
- Durations: placeholder `d hh:mm`.
- Missions: the geo-dare places are listed under the target zones ("Targets – zones and places"); loading whole
  categories from OpenStreetMap (Overpass) removed.

## 2026-12-01 (inputs, map, data removal)

- Durations typed like a timer in one box (also add / remove time, freeze, pillory); distances in one box (m / km).
- Zone size on the map: a handle on the edge of the selected zone (mouse and touch).
- The toys' "never drives" confirmation at the top of the Toys tab.
- A lock's data on the server is deleted as soon as the lock ends (unlocked or deleted); a daily check catches the rest.

## 2026-12-01 (settings UX and unified limits)

- **Number fields** can be cleared and retyped; durations and distances as split boxes (d / h / min, km / m).
- **Settings file** (export / import) as a bar at the bottom of the settings page instead of a tab.
- **Unified limits:** "at least / at most N per hour · day · week · lock" for mission goals (two rows), mission
  declines, teasing (replaces "on average every"), rewards (overall + per zone) and travel (required km, goal cap,
  vehicle allowance – "every N days" gone; per lock blocks unlocking). Older settings convert.
- **Teasing:** planned per period at random times within the active hours; punishments come first; forbidden zones no
  longer matter.
- **Toys in vehicles:** a "the wearer never drives or cycles" confirmation on the Toys tab (required with toy control);
  with it all toy effects also run as a passenger. Toy safety notes version 3.
- **OpenStreetMap:** a busy Overpass server (502) is retried with growing waits, then a second server; lighter query.
- **Zones:** several types per zone (forbidden only with required, at non-overlapping times); the last zone of a type
  switches its rule off.
- **⚠ on the tab** for the disclaimer, the toy confirmation and unconfirmed "hard to reach" places; Save disabled.

## 2026-12-01 (required zones redesign)

- **Required zones (F2):** two clearly separate kinds of rules. ✋ **Manual check-ins** – only taps count, never
  background locations: a global rule (`rules.required.manual`, one shared deadline over all zones that follow it, active
  hours instead of quiet hours, `blockUnlock` default **off**) and per zone `required.manual: global | own | none` (an own
  rule with its own deadline and consequences). 📡 **Stay inside** – automatic, needs background tracking (switched on
  when adding a window), new optional `arriveWithinMinutes` / `remindBeforeMinutes` (global + per zone). Plain-language
  sentence per zone, an overview and a settings check (`required-text.ts`). Minimum manual interval 15 min.
  ✋ and 📡 have **separate switches** (`manual`, `stay`); while one is off, its global and per-zone settings are hidden
  and ignored.
- **Removed:** "check in anywhere", required "quiet hours", the tracking mode "background tracking only"
  (`tracking.checkins`) – two modes remain: manual / manual + background. Random verification pictures work with any
  tracking.
- **Forbidden zones (F3) always need background tracking** (validation; marking a zone forbidden switches it on). The
  "manual check-in → immediate penalty" mode is gone.
- Older settings load with the new meaning (`migrateConfig`).

## 2026-11-30 (privacy decision)

- **F9 / F5:** the movement detection point (`travel.motion.anchor` / `candidate`) stays exact also with "zones only"
  (decision by the project owner); spec, data model and the privacy guide say so.

## 2026-11-30 (demo controls)

- **Demo controls:** self-lock switch, Chaster timer end (now / in 1 h / none) and ⏩ skip time (+10 min / +1 h /
  +1 day, the simulated cron runs at every due time on the way); the page clock follows the demo clock.

## 2026-11-30 (mission goals)

- **Mission goals:** `rules.mission.goals` – at least / at most this many accomplished missions per day, week and lock.
  A day / week below its minimum → `onShortfall` per missing mission; the minimum per lock blocks unlocking; a maximum
  stops random missions and requests; the wearer may ask for a mission (`request`) while a minimum is open.

## 2026-11-30 (F35 give-up)

- **Key hunt – giving up:** `keyHunt.wearerCanGiveUp` (default on): the wearer may give up the running hunt; it counts as
  failed (`onFail`) and no longer blocks unlocking. `/api/keyhunt` action `giveUp`.

## 2026-11-30 (F35)

- **Key hunt (F35):** `config.keyHunt` – unlocking blocked until the key is found; start at the timer end / after N h / at
  a time / random / by the keyholder; target random point / zone / map place; reveal circle (shrinking), distance,
  direction, hints or toy; time limit with penalty and a moving key, "can't reach" at a cost, night window; new tab.

## 2026-11-30 (F34)

- **Geo dares (F34):** `rules.mission.mapPlaces` – public places loaded once from OpenStreetMap (schools, childcare,
  playgrounds excluded) as mission targets; stay N minutes, verification picture; keyholder can send to a place; new
  consequence 🎯 Dare; secret spots snap to map places.

## 2026-11-30 (F33)

- **Intensity curve (F33):** `config.escalation`; the level rises with lock time and / or penalties (optionally down after a
  clean stretch); the rules run with escalated settings; "📈 Level n of m" on the lock page; new settings tab.

## 2026-11-30 (F32)

- **Hot / cold with toys (F32):** hunt reveal `toy` with `hunt.toyGuide`; missions `guideByToy` / `toyGuide`; secret-spot
  missions (`mission.randomPoint`, wearer action "new spot" with an optional cost). Closer / farther, distance none /
  band / metres; paused in a vehicle.

## 2026-11-30 (F31)

- **Invisible leash (F31):** zone `leash {enabled, startM, maxM, intensity, target, shape, windows}` and zone flag `free`;
  the toy runs outside the nearest leash zone, stronger with the distance; rests in free zones, outside windows and in a
  vehicle. Editor per zone; rules summary lines. New zones are built from the schema defaults.

## 2026-11-30 (F30)

- **Random teasing (F30):** `rules.toy.tease`: sessions at random times within active hours (random / build / denial),
  optional warning, never in a vehicle or excluded zones; kept-running effects pause meanwhile; settings in the toys tab,
  a line in the rules summary.

## 2026-11-30 (F27 addition)

- **Toys never run in a vehicle:** mode detection also runs with toy control (travel rules off); in a vehicle, effects pause
  and one-off toy actions are skipped and logged; stop and the wearer's toy test still work. Safety note updated.

## 2026-11-30 (F29)

- **Sealed rules (F29):** `config.seal {enabled, peek {allowed, cost}}`; the wearer sees no rules or causes (only costs,
  deadlines, targets, warnings), zones without roles; places confirmed first (one confirmation with scenarios); peek
  opens the settings for 15 min at a cost; the seal cannot be removed during the lock. Also: confirming the places now
  draws the first scenario only from scenarios that are ready (e.g. OwnTracks set up).

## 2026-11-30 (spec)

- **Self-lock specials specified (F29–F35):** sealed rules, random teasing sessions, invisible leash, hot / cold with toys,
  intensity curve, geo dares from the map, the key hunt; F27 addition: toys never run in a vehicle.

## 2026-11-30 (defaults)

- **New defaults:** new zone radius 50 m, required check-in every 80 min, "must stay inside" cooldown 10 min,
  forbidden first penalty after 5 min, reward cooldown 3 h, the wearer may give up a hunt, wrong-guess cooldown 5 min,
  random missions every 40 min on average, the wearer may draw scenarios, background tracking on, delayed locations
  accepted up to 2 h, location sharing "exact coordinates". The rule tests pin the former values where they rely on them.

## 2026-11-30

- **Random scenarios (F28):** a scenario is a settings file (exported from a normal setup) with name, weight, timer,
  visibility / mystery and start / end consequences; import several files or a pack, preview, download / replace, pack
  export, demo example pack, `config.html?builder`; draws at the start, on a schedule, at random, by the keyholder or the
  wearer; the wearer confirms all places (without roles) before the first draw; stored in D1 (migration 0003);
  `/api/scenario`; keyholder notice kind `scenario`.

## 2026-11-29

- **Travel on foot / by vehicle (F5):** replaces "every accepted location adds its straight-line distance". GPS-noise
  filter (±50 m, 50 m / doubled-accuracy minimum step, 15-min gaps), mode detection (vehicle over 15 km/h, confirmed by
  two fast locations / 200 m, OwnTracks `vel`, 3 min slow = on foot again); per mode goals, a required distance per
  period and "forbidden" (grace, repeats, allowed windows, daily allowance; editor: vehicles only); keyholder switch
  `travelMode`; travel needs background tracking (OwnTracks *move*). Manual check-ins no longer count.
- **Export settings while the lock runs (F24):** "💾 Export settings" in the rules card of the lock page (keyholder, or the
  wearer of a self-lock); `POST /api/config/export`. The download helper moved to `lib/settings-file.ts`.
- **Demo bar:** an icon on every button.

## 2026-11-26

- **Toy limits in XToys (F27):** the toy setup no longer has `maxIntensity` / `maxSeconds`; the generated script has no
  caps (`setMaximum` removed) – the wearer sets the limits in XToys. Lockation sends 0–100 %, the rule's duration (≤ 3600 s,
  shock ≤ 10 s); kept-running effects use 300 s patterns. Toy safety notes v2. Older setups still load (limits dropped).
- **Config tabs:** the 🗺️ / ⏱️ / 🛡️ tab icons get the emoji variation selector, so they show as icons everywhere.
- **Toy actions that keep running (F27):** replaces zone `toy.whileInside` and `rules.toy.whileOutsideRequired`. A `play`
  toy consequence takes `keep {until: leave | return | released | time, minutes?}` – the editor offers the endings that
  fit the trigger; state `toy.kept`; no stacking; intensity changes stick until the effect ends ("stronger at every
  penalty"); `stop` ends kept effects; emergency stop clears them.
- **Toy emergency stop: consequences optional (F27):** `rules.toy.onEmergencyStop` may be empty; the wearer's card, the
  rule summary and the keyholder notice then say that it has no consequences.
- **Toy types vibrator + rotator and rotator (F27):** XToys types `part-vibrator|part-rotator` (channels vibration,
  rotation) and `part-rotator` (one channel).

## 2026-11-25

- **Toy effects while inside (F27, step 3):** zone `toy.whileInside` and `rules.toy.whileOutsideRequired` (need background
  tracking); reconciled after every evaluation into `state.toy.running`; self-ending patterns renewed a minute before
  their end via the due cron; one-off actions pause and resume them; highest intensity wins per toy channel; starts /
  stops logged; the toy card shows running effects; demo casino plays a wave while inside.
- **Toys in a lock (F27, step 2):** `rules.toy {enabled, onEmergencyStop}`, consequence type `toy` (play / intensity / shock /
  stop; target body part, toy type, channel), app port `toys` (Webhook ID in D1 `toys`, migration 0002), endpoints
  `/api/toy/connect|test|confirm|emergency-stop`, toy card on the main page, 🎮 Toys tab, demo (shown only unless real
  sending is switched on), lock-log details with a cheeky comment, skipped actions logged, stop on session end.
  High-priority keyholder notices bypass the per-kind rate limit.
- **Toy test page (F27, step 1):** `toys.html` – toy list (type, body part, limits), generated Lockation XToys script, tests
  per toy / channel (patterns, intensity, ±10 %, shock, stop), test all, stop all, "which toys does XToys see" (WebSocket
  `getToys`), toy setup export / import; Webhook ID stays in the browser. Core: `packages/core/src/toys.ts`.
- **Toy control via XToys (F27) specified** (not implemented): Lockation proxy script (one webhook, toy + channel in the
  body), toy types with channels (e-stim 2, vibrator 1, dual vibrator 2, vibrator + rotator 2) and body parts, per-toy
  limits, toy test page and demo panel, consequence type `toy` incl. intensity changes, "while inside" with dead-man's
  switch, emergency stop with punishment and reconnect, toy disclaimer, no manual control during a lock, no automatic
  pause; liveness check on hold.
- **Surprise zones (F26):** zone role `surprise` – visible zones whose outcome is drawn by weight on entering (reward,
  punishment, or a hold: stay for a while / until the keyholder releases, at the latest after `holdMinutes`); once or every
  visit; early leave consequences; map marks new / visited / used / holding; `/api/surprise` release.
- **Surprise missions (F25):** `rules.mission` – random (every n min ±50 %, within active hours) or sent by the keyholder:
  reach a non-forbidden zone within `leadMinutes`; `onSuccess` / `onFail`, reminder, penalty-free declines per day,
  keyholder cancel. `state.mission`, `/api/mission`, keyholder notification switch `mission`, Missions tab, mission card.
- **Random hunt route:** `rules.hunt.random {enabled, min, max}` – at the start (or first evaluation of a running hunt) N ∈ [min, max]
  checkpoints are drawn from the pool in random order (`state.hunt.route`); everything (counts, hints, map, OwnTracks sync,
  order sequence/any) uses the route. Validation: min ≤ max ≤ pool size. Makes hunts possible on self-locks.
- **ntfy errors explained:** status, ntfy error text and a hint; the token is trimmed.

Condensed history of the specification and the implemented behaviour, newest first. Feature IDs refer to
[03-features.md](03-features.md).

## 2026-11-24

**Decisions (spec updated, implementation in progress)**
- v1 compatibility removed: no `migrateConfig` from v1, no v1 state migration; stored configs must be version 2.
- `tracking.checkins` is `both | auto`; manual-only = tracking disabled. The legacy `manual` mode and the old
  `countsAsCheckin` / `liveOnly` fields are gone.
- `rules.required.combine` removed: each required zone always has its own deadline (no shared "any of them" deadline).
- Scheduled hunt start time is interpreted in the lock's timezone.
- Shared application service in `packages/core` with ports for Chaster calls, storage and notifications, used by the
  worker and the demo backend.
- `/health` returns `{ok, version, commit}`.
- Spec set cleaned up: current-state spec, `05-iterations.md` replaced by `05-roadmap.md`, this changelog.

**Implemented**
- Demo: map clicks can send fake background locations (toggle in the demo bar); a click inside a zone is a normal map click
  where zones aren't selectable (F13).
- UI: checkboxes sized to their text, demo bar buttons the same height, Import / Export as its own tab.
- Check-in mode selector "How is the location collected?" (`checkins: manual | both | auto` replacing `countsAsCheckin` /
  `liveOnly`) (F14).
- Required interval minimum 3 min when background locations count, 5 min with manual check-ins; OwnTracks report interval
  = half the shortest interval, 120–300 s, pushed with `setConfiguration` (F2, F14). "Check in anywhere" explained.
- Zone actions on enter / leave with minimum stay and cooldown, for every zone incl. neutral (F21).
- Hunt control: start `auto | wearer | keyholder | scheduled`, `pauseBy`, keyholder force-start and penalty-free end,
  wearer give-up with `onAbort`; statuses `not_started | paused | aborted`; `POST /api/hunt` (F6).
- Tracking setup confirmed by a manual send (OwnTracks trigger `u`, `verifiedAt`); setup panel polls and shows "Setup
  complete" (F14).
- Test notification on setup and `POST /api/notify/test` (F22).
- Reachability: one confirmation for all flagged places (F17).
- Settings export / import (F24).
- Config page: inline validation next to the fields instead of a list on top (F11).
- Tracking card: live countdown to the next expected location and delay counter (F14).
- OwnTracks iPhone setup: *Allow external configuration* explained in the setup panel, guide, FAQ and README.
- Disclaimer shown only on the Zones tab until accepted; adding places requires it (F18).
- iframe-resizer child script so Chaster grows the iframe to the page height (F19).
- D1 database id added to `wrangler.toml`.

## 2026-11-23

**Configuration v2 and worker v2** (implemented)
- Zone roles (`required` and/or `reward`, or `forbidden`, or neutral) replacing per-rule zone lists; per-zone match mode
  (F1).
- Required: one deadline per zone, optional "anywhere" deadline, grace default 15 → 5 min, optional warning before
  deadlines, per-zone extra lists (F2).
- Curfew (F15) removed and merged into per-zone time windows: "must stay inside" windows on required zones, forbidden-only-
  during windows on forbidden zones, with weekdays.
- Forbidden: escalation timeline 2 / 10 / 5 / 1 min with per-zone overrides, re-entry continues the visit, `when`
  scheduling (`every | everyNth | nth`), also for missed and missing-signal lists; `entryConfirmMinutes` dropped (F3, F7).
- Reward: per-zone cooldown, daily cap, minimum stay and extra reward; rule cap is overall (F4).
- Hunt: reveal `all` (new default, no wrong guesses), order `sequence | any`, visible checkpoints synced to OwnTracks (F6).
- Tracking: missing-signal default 180 → 20 min (minimum 15), OwnTracks mode `auto | move | significant` with
  `setConfiguration`, missing-signal quiet hours and warning (F14).
- Notifications via ntfy (account token `NTFY_TOKEN`) for the wearer and the keyholder with switchable events (F22).
- Configuration changes during a lock: diff, log entry, notification, notice until acknowledged (F23).
- Random verification pictures for live-only locks (F8).
- Reachability safety check (water, sea, glacier / cliff, restricted areas, no access); altitude check dropped (F17).
- Storage moved from KV to D1; cron every minute for due sessions plus a full sweep every 5th minute.

**Earlier the same day**
- Mobile layout (max. 618 px), live position on the map, last reported position, real tracking status
  (`not_set_up | waiting | connected | no_signal`), access control to wearer / keyholder incl. configuration endpoints;
  lock history keeps zone names (F19).
- Minimum zone radius 50 → 20 m with a hint below 100 m; at most 20 zones + checkpoints (F1).
- Operator contact via GitHub issues; beta release plan.
- Disclaimer page and keyholder confirmation (F18); MIT licence.
- Live tracking only (F16) and background tracking with OwnTracks (F14), curfew (F15).
- Project renamed from GPS Lock to Lockation.
- Initial beta: rule engine, worker, web app, docs (F1–F13).
