# 03 – Feature Specification (current state)

This is the current behaviour of Lockation. Each area has a stable feature ID (F1 …) and acceptance criteria (AC). The ACs
are covered by automated tests (`packages/core/test`, `apps/worker/test`, `apps/web/test`); test `describe` blocks
reference the feature IDs. How the features got here is in [CHANGELOG.md](CHANGELOG.md); the old numbering is mapped in
[§ Feature ID mapping](#feature-id-mapping). Shapes are in [04-data-model-and-api.md](04-data-model-and-api.md).

**Terms.** *Fix* = one GPS reading. *Check-in* = a fix the wearer submits from the main page. *Background location* = a
position sent by OwnTracks. *Observation* = either of them. *Accepted* = passed anti-cheat. *Clearly outside* = `distance −
accuracy > radius` (leave hysteresis). All times of day (windows, quiet hours, daily caps, scheduled hunt start) are in the
lock's `timezone`.

---

## Zones and places

### F1 – Zones, roles and geofence matching

- A zone is a circle `{id, name, lat, lng, radiusM}` with **20 m ≤ radius ≤ 50 km**; the editor shows a hint below 100 m
  (indoor GPS is often less precise). Zone ids are unique.
- A lock has at most **20 places in total** (zones + hunt checkpoints, `MAX_PLACES`) – the iOS limit of monitored regions
  per app, so every visible place can be synced to OwnTracks. The editor shows "N / 20 places used" and blocks adding more;
  validation: "at most 20 zones and hunt checkpoints in total (currently N)".
- **Roles** (several per zone since 2026-12-01): `required`, `reward` and `surprise` combine freely; `forbidden` combines
  only with `required` – and only with forbidden times that never overlap the zone's stay-inside windows (e.g. *Home*
  forbidden on Tuesdays during school, required at night); or none (*neutral*). Removing the last zone of a role switches
  its rule off (a note says so). A rule
  tab lists only the zones of its role; per-zone values override the rule values. Dropping a role removes the zone's
  settings for that role (confirm dialog if there are any).
- Distance: haversine in metres (Earth radius 6 371 008.8 m).
- **Match mode** per lock (`matchMode`, default `lenient`), overridable per zone and per checkpoint:
  - `lenient`: inside ⇔ `distance ≤ radius`;
  - `strict`: inside ⇔ `distance + accuracy ≤ radius`.
  Leaving always uses the hysteresis rule (clearly outside), independent of the mode. Giving a zone the forbidden role
  suggests `strict` unless a mode was chosen.

AC: 1. Haversine within 0.5 % of reference values (Zürich→Bern ≈ 95.5 km; 0 for identical points). 2. Lenient: a fix on
the border is inside; strict: a fix whose accuracy circle crosses the border is outside. 3. Radius < 20 m or > 50 km,
duplicate ids, `forbidden` combined with another role and more than 20 places are rejected. 4. Per-place match mode
overrides the lock mode; without it the lock mode applies.

### F17 – Reachability safety check

Every zone and checkpoint is checked in the config page when it is added, moved or resized (debounced):

| Check | Source (free, no key) | Flag when |
|---|---|---|
| Water | OSM Overpass (`natural=water`, `waterway=riverbank`, `water=*`) | the place is entirely in water |
| Sea | Nominatim reverse (`zoom=10`) has no land result | centre is offshore |
| Glacier / cliff / bare rock | Overpass | entirely inside / centre on it |
| Restricted area | Overpass (`landuse=military`, `aeroway=aerodrome\|runway`, `railway=rail`) | entirely inside, or centre on runway / track |
| No access | Overpass: no `highway=*` within radius + 100 m | nothing walkable nearby |

- "Entirely" = centre + 8 sample points at 0.7 × radius all fail; partial failures give a non-blocking info note.
- There is no altitude check. Results are cached in `sessionStorage`; Nominatim ≤ 1 req/s. Only the keyholder's place
  coordinates are sent to OSM services, never wearer locations. An unreachable service → "could not be checked", not blocking.
- **One shared confirmation** ("I know – these places are intentionally hard to reach") covers all flagged places; it is
  stored per place as `reachabilityAck {reasons, at}`. Moving/resizing re-runs the check; changed reasons clear the ack.
  Saving is blocked (Chaster save → `save_failed`) while a flagged place is unconfirmed. The worker validates only the shape.
- The wearer sees confirmed places with the reason ("⚠ This zone is in a lake – confirmed as intentional by the keyholder");
  hidden hunt checkpoints only produce a generic note ("one checkpoint is in difficult terrain").

AC: 1. Sample-point logic (all / some / none failing). 2. Parsers work on recorded API responses. 3. Save blocked until
confirmed; one confirmation acknowledges all flagged places. 4. Ack cleared when reasons change. 5. Service failure is
non-blocking. 6. Wearer texts never reveal hidden checkpoints.

---

## Rules

### F2 – Required zones

> Redesigned 2026-12-01 with the project owner: two clearly separate kinds of rules – ✋ **manual check-ins** (the wearer
> taps "Check in") and 📡 **stay inside** (checked automatically by background tracking). "Check in anywhere" and the
> separate "quiet hours" are gone; background locations never meet a check-in deadline.

**Two switches** (`rules.required.manual`, `rules.required.stay`): ✋ and 📡 are switched on and off separately; the rule
counts as enabled while either is on (`enabled = manual || stay`, set by the settings page). While a switch is off, its
global **and** per-zone settings are hidden on the settings page and ignored by the engine (the values are kept). With
both off the zones show "Nothing is required here yet".

**✋ Manual check-ins.** The wearer taps **Check in** inside a zone at least every N minutes. Only manual check-ins count –
background locations never do. Works with and without background tracking. Off = no check-in deadline at all, also not
for zones with an own rule.

- **Global rule** `rules.required {manual (✋ on/off, default false), intervalMinutes (240), graceMinutes (5), warnBeforeMinutes?,
  hours: Window[] (empty = around the clock), blockUnlock (false), onMissed, onSuccess, onOutside}`: **one shared
  deadline**, met by a check-in in **any** zone that follows it ("Home *or* Work every 4 h").
- **Per required zone** `required.manual`: `global` (default – one of the places of the global rule), `own` (an own rule
  with its own deadline), or `none` (no manual check-ins there).
- **Own rule** (`manual: own`): `intervalMinutes?`, `graceMinutes?`, `warnBeforeMinutes?`, `hours?`, `blockUnlock?` – unset
  values come from the global rule; `onMissed` / `onSuccess` are its **own** consequences (the global ones don't apply).
- Deadlines are slots: `*` = the global rule, else the zone id. `deadline = (last valid check-in ?? lock start) + interval`
  of **active time**: the clock only runs inside the rule's active hours (every 2 h, 08:00–22:00, check-in at 21:00 →
  due 09:00 the next day).
- A valid check-in applies the rule's `onSuccess` and resets its deadline. A manual check-in outside **every** zone that
  takes part in manual check-ins applies `onOutside` once.
- The cron applies `onMissed` (`when` scheduling) once when `now ≥ deadline + grace`; the next deadline is `previous +
  interval` (active time), at most 10 per tick. Optional warning `warnBeforeMinutes` (≥ 5, < interval) before each deadline.
- **Blocking unlocking** (`blockUnlock`, default **off**; an own rule may override): while a check-in of that rule is
  overdue, `reasonsPreventingUnlocking` contains "A required check-in is overdue (…)". Otherwise an overdue check-in only
  shows the "!" badge.
- Minimum interval **15 min**.

**📡 Stay inside (automatic)** – `rules.required.stay` (on/off, default false). `stayWindows: {start, end, days?}[]` per zone (≤ 10, may cross midnight; a window belongs
to the day it starts; no `days` = every day). Needs background tracking: adding the first window switches it on (with a
notice); tracking off with windows is a validation error. During an active window, an accepted observation that is
clearly outside applies `onOutsideDuringWindow` (rule + zone lists), at most once per `windowCooldownMinutes`. Being inside
**any** required zone with an active window satisfies all active windows. Optional, global with a per-zone override
(0 = off for this zone):
- `arriveWithinMinutes` – time to arrive after a window starts (the check only starts then);
- `remindBeforeMinutes` – a push to the wearer before a window starts (once per window start; not when already inside).
- `insideMinutes` (global default 30, 0 = on arrival; zone override) + `onInsideDuringWindow` (global + zone list, e.g.
  `unfreeze`): present in the zone N minutes in a row during an active window – counted from `max(presence.since, window
  start)`, leaving resets it – applies the list once per window start and zone (`state.required.windowInside[zoneId]`,
  stable key `inside:<zone>:<start>`). Checked on observations and on ticks; `nextDueAt` wakes for it. Not a penalty
  source; the keyholder is told.

**Plain language.** The settings page shows one sentence per zone ("✋ Tap "Check in" here or at Work at least every 4 h
(08:00–22:00)", "📡 Stay inside Tue 08:00–16:00 – checked automatically, no tapping", "✋ No manual check-ins (the global
check-in rule is off)") and an overview ("2 check-in deadlines: Home or Work every 4 h · Gym every 24 h. 1 automatic rule:
CSS (stay inside)."). The wearer's rule summary uses the same sentences (`required-text.ts`).

**Settings check** (hints, never blocking): a manual rule shorter than 1 h around the clock ("… needs a check-in every
6 min, day and night – is that intended?"); ✋ on but every zone set to "none"; 📡 on but no window yet; a stay window
without a consequence; stay windows / forbidden zones while "When the signal is missing" is empty
("switching off the phone costs nothing").

**Older settings** (`migrateConfig`, on every parse): `anywhere` is dropped; `quietHours` become the global rule's active
hours (the opposite window); a zone's `intervalCheckins: true` becomes `manual: own` with the former rule + zone
consequences, `false` becomes `none`. Without the two switches: ✋ is on if the global rule was on or a zone has an own
rule, 📡 if a required zone has windows. No running locks needed a migration.

AC: 1. Global rule: a check-in in any following zone resets the one shared deadline; outside all → `onOutside` once.
2. Own rule: its own deadline and consequences; `none` has no deadline; ✋ off = no deadline at all; 📡 off = windows
ignored (and no tracking needed for them). 3. Background locations
never meet a deadline. 4. Active hours pause the deadline clock (also across days / weekdays). 5. `onMissed` once per missed
interval (cap 10 per tick). 6. An overdue check-in blocks unlocking only with `blockUnlock`. 7. The warning is sent once and
never at/after the deadline. 8. Stay window: outside → consequence with cooldown, after the time to arrive; inside any
active zone → nothing; reminder once before the start. 9. Stay windows without tracking are rejected. 10. Older settings
load with the new meaning.

### F3 – Forbidden zones

Rule `rules.forbidden`: `firstWarningAfterMinutes` (default **2**, `null` = off), `firstPenaltyAfterMinutes` (**10**),
`repeatEveryMinutes` (**5**, ≥ 5), `repeatWarningAfterMinutes` (**1**, `null` = off), `onEnter`. Each value can be
overridden per zone; per zone also `windows` and an extra `onEnter` list.

- **Escalation timeline** with background tracking: enter 0′ → ⚠ 2′ → ❌ 10′ → ⚠ 11′ → ❌ 15′ → ⚠ 16′ → ❌ 20′ … until the
  wearer is clearly outside. Warnings tell the remaining time and the consequence ("leave within 8 min or +1 h").
- Each penalty applies the rule list, then the zone's extra list. Each consequence can be scheduled with
  `when: every` (default) | `everyNth: n` | `nth: n` (e.g. pillory every 3rd, freeze only at the 4th penalty).
- Leaving and re-entering within `repeatEveryMinutes` continues the visit (no reset by stepping out and in).
- While inside, the wearer counts as inside as long as the last inside location is not older than the missing-signal time;
  afterwards the escalation pauses and the missing-signal rule takes over.
- **Windows:** without windows the zone is always forbidden; with windows only while one is active. A visit already inside
  at window start begins its timeline at window start.
- **Forbidden zones always need background tracking** (decided 2026-12-01): only it notices entering a zone. Marking a
  zone forbidden or switching the rule on turns tracking on (with a notice); tracking off with forbidden zones is a
  validation error. (The former "manual check-in inside → immediate penalty" mode is gone.)
- Validation: warnings strictly before the next penalty (`firstWarning < firstPenalty`, `repeatWarning < repeatEvery`).
- The editor shows the resulting timeline and the cost of a 1-hour stay.

AC: 1. Default timeline: warnings and penalties at 2/10/11/15/16/20 … min. 2. Per-zone values are independent. 3. Re-entry
within the repeat time continues; leaving stops. 4. No warning at or after a penalty time; switched-off warnings are not
sent. 5. `every` / `everyNth` / `nth` over a 1-hour stay. 6. Forbidden zones without tracking are rejected. 7. Windows and visits
spanning a window start. 8. Idempotency keys per zone, visit and penalty number.

### F4 – Reward zones

Rule `rules.reward`: `cooldownMinutes` (180), `atMost {count, per}` (1 per day; overall cap across all reward zones,
"per" = hour / day / week / lock – see *Unified limits*), `dwellMinutes` (0), `onEnter`. Per zone: `cooldownMinutes?`,
`atMost?` (the zone's own cap), `dwellMinutes?`, extra `onEnter`.
An accepted observation inside a reward zone applies the reward after the minimum stay (continuous presence), limited by
the zone cooldown, the zone's daily cap and the overall cap.

AC: 1. Reward applied. 2. Zone cooldown and zone cap independent per zone. 3. Overall cap respected and reset the next day.
4. Dwell respected (inside observation or leave after the dwell time).

### F21 – Zone actions (enter / leave)

Every zone, whatever its role (neutral too), can have `actions {onEnter, onLeave, minStayMinutes, cooldownMinutes}`.
*Enter* = presence starts; *leave* = clearly outside after a stay of at least `minStayMinutes` ("45 min at the gym →
−1 h"). Each action runs at most once per `cooldownMinutes`; idempotency keys are stable per visit.

AC: 1. Enter and leave fire once per visit. 2. Leave before the minimum stay does nothing. 3. Cooldown respected.
4. Works for neutral zones.

### F5 – Travel: on foot and by vehicle

> Status 2026-11-29: specified (replaces the former "every accepted location adds its straight-line distance").

Lockation tells **🚶 on foot** (walking and running) from **🚗 vehicle** (bike, e-scooter, bus, tram, car, train, …) and
counts only real movement, not GPS noise. Travel needs **background tracking** (enabling travel switches it on, and
OwnTracks is provisioned in *move* mode). Only background locations count; manual check-ins do not.

**Counting (always on)**

- **Accuracy:** locations worse than ±50 m are ignored for travel.
- **Minimum step:** Lockation keeps the last *counted* point (anchor). A new location counts only once it is at least
  `max(50 m, 2 × (accuracy of the anchor + accuracy of the location))` away (reported accuracies are 68 % radii, doubled
  ≈ 95 %); then the straight-line distance is added and the
  anchor moves. Noise inside the accuracy circles never adds up.
- **Gaps:** if the anchor is older than 15 min, the stretch cannot be verified (bus?) – not counted, the anchor restarts.
- **Speed:** of a stretch = the OwnTracks speed of the location (`vel`, GPS) if present and higher, otherwise distance /
  time. Below 1 km/h a counted stretch is treated as drift (anchor moves, nothing counted).

**Mode detection** (`still`, `foot`, `vehicle`)

- A stretch over `vehicleKmh` (default **15 km/h**) is *fast*. A first fast location is only a *candidate* (the anchor
  stays). **Vehicle** is confirmed when the next location is fast again and at least **200 m** from the anchor; that
  distance then counts for the vehicle. A GPS outlier jumps back – the candidate is dropped and counts for nothing.
- While in a vehicle, slow stretches (bus stop, traffic jam, a train in a station) still count for the vehicle. Only after
  `backOnFootMinutes` (default **3 min**) without fast stretches the wearer is **on foot** again.
- No movement beyond the minimum step for 3 min → `still`. No location for 15 min → `still` (unknown).
- Bikes and e-scooters are vehicles (over 15 km/h). Very fast runners (over 15 km/h) can be misdetected.
- Mode changes are logged ("🚗 Vehicle detected", "🚶 On foot again") and make the location notable (history).

**Rules per mode** – `rules.travel.foot` and `rules.travel.vehicle`, each with any combination of:

1. **Goals (counter):** `goals {enabled, stepKm, cap?: {km, per}, onStep}` – for every full `stepKm` in this mode, `onStep`
   applies (time consequences scaled by the number of steps, others once per location). `cap` limits what counts per
   hour / day / week / lock.
2. **Required distance:** `required {enabled, km, per, onMissed, perMissingKm}` – at least `km` per hour / day / week
   (calendar, lock timezone; the first, partial period is not checked). At the end of a full period with less, `onMissed`
   applies – once, or with `perMissingKm` time consequences scaled by the missing kilometres (rounded up). `per: lock`
   blocks unlocking until the distance is done. (Until 2026-12-01: "every N days" from the lock start – converted to per
   day / week with the km scaled; "only the first period" → per lock.)
3. **Forbidden:** `forbidden {enabled, graceMinutes (0–60), repeatEveryMinutes (5–1440), onDetected (with "when"),
   allowedWindows, allowance?: {km, per}}` – when the mode is detected outside the allowed time windows and beyond the
   allowance (if set):
   - with a grace period, the wearer is warned first (push, high priority: "🚗 Vehicle detected – get off within 5 min,
     otherwise: …"), the first penalty applies after the grace period if the mode lasts;
   - then repeats every `repeatEveryMinutes` while it lasts (penalty n, `when` every / every n-th / only n-th);
   - ends when the mode ends (logged). The keyholder is notified (new switch `travelMode`, on by default).
   - Built for both modes; the editor offers "forbidden" for vehicles only (on foot: no good use yet – GPS cannot see
     movement below ~50 m, so "don't move" inside a zone is not detectable).

**Visible**

- Lock page, card 🚶 Travel: current mode (🧍 / 🚶 / 🚗 since …), per mode: total, today, next goal, required progress
  (`3.2 of 5 km, period ends …`), an active vehicle warning / penalty.
- Rule summary per mode; config changes are summarised ("Travel rules changed").

**State** `travel {day, motion {mode, since?, lastAt?, anchor? {lat, lng, at, acc}, candidate?, slowSince?}, foot, vehicle}`,
per mode `{totalKm, kmToday, pendingKm, period {index, km}, violation? {since, penalties, warnedAt?}}`. `nextDueAt` covers
period ends, grace / repeat times and the 15-min staleness of the motion.

**Later (noted):** hunts and surprise missions "on foot only" (a vehicle trip to the target fails it), and predefined
trips between zones (from zone A to zone B, on foot / no vehicle) – the mode detection is designed to be reused there.

AC: 1. Standing still with ±40 m jitter adds no distance. 2. A train ride counts for the vehicle, not on foot, including
its stops. 3. A single GPS outlier (fast jump) counts for nothing and does not switch the mode. 4. 2.5 km on foot with a
1 km step → 2 steps, 0.5 km carried over. 5. A missed required distance applies `onMissed` once per period (scaled with
`perMissingKm`). 6. A forbidden vehicle warns first (grace), then penalises and repeats while it lasts; allowed windows
and the daily allowance are respected. 7. Travel needs background tracking (validated; switched on by the editor).

### F6 – Scavenger hunt

Rule `rules.hunt`: `checkpoints[{id, name, lat, lng, radiusM, hint, matchMode?}]`, `reveal`, `order`, `start`,
`startAt?` / `startAfterMinutes?`, `pauseBy`, `wearerCanAbort`, `timeLimitMinutes?`, `blockUnlockUntilComplete`,
`wrongCooldownMinutes`, `onCheckpoint`, `onWrong`, `onComplete`, `onTimeout`, `onAbort`.

- **Reveal:** `all` (default) = hint + all checkpoints pinned on the map with status; `map` = hint + pin of the current
  (or open) checkpoint; `distance` = hint + distance band (`< 200 m`, `< 500 m`, `< 1 km`, `< 5 km`, `> 5 km`); `hint` =
  hint only.
- **Order:** `sequence` (default) – only the current checkpoint counts, walking through a later one does nothing; `any` –
  every unfound checkpoint counts. `onCheckpoint` per find, `onComplete` when all are found.
- **Wrong guesses:** with `hint` / `distance` / `map` the wearer can submit a hunt guess; a guess outside the target applies
  `onWrong` (cooldown). With `all` there are no guesses. Background locations are never wrong guesses.
- **Random route** (`random {enabled, min, max}`): the checkpoints are a pool; when the hunt starts (or at the first
  evaluation of a running hunt) N ∈ [min, max] checkpoints are drawn in random order and stored as `state.hunt.route`.
  Counts, hints, map, OwnTracks sync and the order rule use the route only. Validation: `min ≤ max ≤ pool size`.
  AC: the route has min…max distinct checkpoints, is drawn once and kept; undrawn checkpoints never count.
- **Start:** `auto` (with the lock), `wearer`, `keyholder` or `scheduled` (`startAt` = UTC instant, entered as date/time **in the
  lock's timezone**, or `startAfterMinutes` after the lock start; run by the cron). The keyholder can always force-start. On a
  self-lock the wearer may always start.
- **Pause:** `pauseBy: nobody | keyholder (default) | both`. A pause stops the time limit; checkpoints don't count and are
  hidden before the start and while paused.
- **End:** the keyholder can end the hunt without consequences (`aborted`). With `wearerCanAbort` the wearer can give up:
  status `failed`, `onAbort` applies.
- Optional time limit (extended by paused time): the cron applies `onTimeout` once and fails the hunt.
- `blockUnlockUntilComplete` adds an unlock blocker until the hunt is completed, failed or aborted.
- **OwnTracks sync:** visible checkpoints are pushed as waypoints `"Hunt <n>: <name>"` – `all`: all unfound; `map`: the
  current/open one; `hint` / `distance`: none. An *enter* transition completes the checkpoint like a position inside it.
  Found checkpoints are removed with the next push.
- Hidden checkpoints (coordinates, names) are never sent to the wearer or to OwnTracks.

AC: 1. Sequence advances in order; the last checkpoint completes. 2. Any-order counts every open checkpoint. 3. `onWrong`
with cooldown; no guesses with `all`. 4. With `hint` / `distance` / `map` no hidden checkpoint data reaches the wearer
view; with `all` the full list is sent. 5. Timeout once, extended by pauses. 6. Start modes, scheduled start in the lock
timezone, pause permissions, keyholder force-start and penalty-free end, wearer abort with `onAbort`. 7. Unlock blocker set
while open, cleared afterwards. 8. Waypoints per reveal mode, re-push after a find.

### F26 – Surprise zones

Zone role `surprise` (combines with `required` / `reward`, not with `forbidden`), rule `rules.surprise {enabled, showPossible}`, per zone
`surprise {visits: once | repeat, cooldownMinutes, outcomes[≤10]}`; outcome `{id, label, weight, onEnter, hold: none | stay |
keyholder, holdMinutes, onReleased, onEarlyLeave}`.

- Entering (presence starts) draws one outcome by weight (injected RNG) unless `once` and visited, or `repeat` within the
  cooldown, or a hold is running. `onEnter` applies; with a hold, `state.surprise.zones[id].active {outcomeId, since, until, mode}`.
- Hold ends: `until` reached while still present (tick) → `onReleased`; leave detected before `until` → `onEarlyLeave`
  (penalty source); keyholder `/api/surprise {action: {type: "release", zoneId}}` → `onReleased`. `holdMinutes` is required for
  both hold modes (keyholder: latest release). `nextDueAt` includes `until`.
- View: `ZoneView.surprise {status: new | visited | used | holding, visits, last, once, possible?}` (`possible` for the
  keyholder, for the wearer only with `showPossible`); `surpriseHolds[]`; rule summary never lists outcomes unless shown.
  Lock-page action: "Stay in … until …" with badge. Keyholder notification switch `surprise`.
- Map: new 🎁 pink · visited 🎁✓ pink dashed · used ✓ grey dashed · holding ⏳ highlighted.
- `diffConfig`: only `"<zone>" surprise changed.` – never the outcomes.
- AC: once-zones draw exactly once; weights respected; early leave and release are exclusive per hold; nobody is held
  longer than `holdMinutes`.

### F25 – Surprise missions

"Be at zone X by 14:30!" – `rules.mission`.

- **Targets:** `zoneIds` (empty = all) – **never forbidden zones** (validation rejects them; at least one target needed).
  Random missions skip zones the wearer is in (presence) and zones closer than `minDistanceM` to the last accepted
  position; the previous target only if nothing else is left.
- **Random missions** (`random {enabled, everyMinutes, activeHours}`): the next one is scheduled `everyMinutes × (0.5 … 1.5)` after
  the previous one ended (or the first tick); only within the active hours (lock timezone, start = end → all day),
  otherwise moved into the next window. Missions are started by the tick (`state.mission.nextRandomAt`).
- **Keyholder** (`keyholderCanSend`): send a mission by hand (zone, 5–720 min) or cancel the running one. Not on self-locks.
- **Mission:** `leadMinutes` to get there; an accepted check-in or background location inside the zone between issue and
  deadline → `onSuccess`. After the deadline + grace (5 min with tracking, else 1 min – late deliveries of fixes taken in
  time) → `onFail` (counts as penalty). Optional reminder `warnBeforeMinutes` before the end.
- **Decline:** the wearer may decline `declines {count, per}` missions (default 1 per day; 0 = never) without penalty;
  the keyholder is told.
- **Goals** (`goals {atLeast?: {count, per}, atMost?: {count, per}, onShortfall, wearerCanRequest}` – two rows, each
  with its own unit hour / day / week / lock; added 2026-11-30, unified 2026-12-01): limits of **accomplished** missions.
  - A period of the "at least" row that ends below it → `onShortfall` once per missing mission (wake-up at the period
    end). The lock's first, partial period is not checked.
  - "At least … per lock" **blocks unlocking** (`reasonsPreventingUnlocking`) until it is reached.
  - "At most" reached → no random missions and no wearer requests for the rest of that period; missions the keyholder
    sends and dares (penalties) still come.
  - `wearerCanRequest` (default on): while the minimum is open and the maximum not reached, the wearer may ask for a
    mission now (action `request` – a random target, ignores the active hours).
  - Validation: the rows must fit together (e.g. at least 2 per day needs at most ≥ 14 per week); a minimum needs
    random missions, requests or the keyholder. State `mission.goals {done: ISO[], key, full}`; the lock total is
    `succeeded`. Implementation: `mission-goals.ts`. The mission card shows the progress.
- **Notifications:** wearer – mission (high), reminder (high), result; keyholder switch `mission`.
- **UI:** Missions tab; mission card with countdown, decline / cancel / send, target highlighted on the map; lock-page
  action shows "Mission: be at … by …" with a badge. Demo: *Random mission now*.
- AC: a forbidden zone is never a target; a mission succeeds only inside the target before the deadline; fails once after the
  grace; random missions never start outside the active hours; declines are limited per day.

### F27 – Toy control via XToys (planned)

> Status: steps 1–3 **implemented** (toy test page and script; toys in a lock with consequence type and emergency stop;
> toy actions that keep running). Liveness check on hold.

Lockation's rules control the wearer's toys through an **XToys private webhook**
([guide](https://guide.xtoys.app/tools/webhook.html)). Toy actions are a new consequence type; during a lock nobody
controls the toys by hand – neither the keyholder nor the wearer. Only the toy test (before a lock, or in the demo) is
manual.

**Lockation XToys script (proxy)**

- One XToys script, provided by Lockation and documented in the guide, receives every webhook call and **dispatches it to
  the right toy and channel** given in the request body. One webhook ID controls all toys of the wearer.
- The script is **generated from the wearer's toy list** (`buildXToysScript`, format of an official
  XToys script export, not in the repo; webhook block and variable injection as in the Bondage Club XToys integration): a
  `webhook` block (the **cloud** private webhook, outbound enabled – *not* `local-webhook`, which only listens on the
  phone's LAN), webhook keys injected into the JavaScript via the action's `variables` list (`t_<key>`), one output slot per
  toy (`part-vibrator`, `part-vibrator|part-vibrator`, `part-estim|part-estim`, `part-vibrator|part-rotator`, `part-rotator`, key `<type>-a…h`), `setVolume 0` per
  channel as initial actions (no caps in the script – the wearer's limits are their XToys settings, 2026-11-26), a `lockation` webhook trigger whose ES5 code
  dispatches `{cmd, slot, ch, shape, level, delta, seconds}` (`setVolume` / `setPattern` / `setShock2` with `actionChannel`
  1 / 2 / all), a `getToys` trigger that reports the connected toys per slot (outbound), and final actions that stop
  everything. The wearer connects each real toy to its slot in XToys.
- Timed actions are **non-looping drawn patterns that end at 0**, so a toy stops by itself after `seconds` (dead-man's
  switch on the toy side); the level is the slot's volume, so `intensity` changes apply to the running pattern.

**Toys, types and channels**

| Type | Channels |
|---|---|
| `estim` – e-stim unit | `A`, `B` |
| `vibrator` – single motor | `main` |
| `dual_vibrator` – two motors | `A`, `B` |
| `vibe_rotator` – vibration + rotation (XToys `part-vibrator\|part-rotator`) | `vibration`, `rotation` |
| `rotator` – rotation only (XToys `part-rotator`) | `main` |

- Each toy: id, name, **type**, **body part** (`genitals`, `anal`, `nipples`, `other`), up to 8 toys per lock.
- **Limits are set in XToys** (2026-11-26, replaces the former wearer limits `maxIntensity` / `maxSeconds` in Lockation):
  the wearer sets the maximum intensity of each toy / channel in XToys. Lockation sends 0–100 % and the duration the rule
  says (≤ 3600 s, shock ≤ 10 s). The keyholder sees toys, types and body parts – never the Webhook ID.

**Connection (wearer, during a lock)**

- The wearer creates a *private webhook* on their XToys profile and enters the **Webhook ID** and their toys on the
  Lockation main page. The ID is the only credential: stored server-side only (D1), never in the session view, never shown
  to the keyholder, never logged, deleted when the lock ends or the toys are disconnected.
- Before connecting, the wearer must accept the **toy disclaimer** (versioned like F18): toys can act at any time, also in
  public, in a car, on a train or at work – the wearer is responsible for where they are; never use it while driving or
  operating machinery; e-stim safety (never across the chest / heart, follow the device's instructions); consent; XToys
  must be running with the toys connected; Lockation cannot confirm that a toy reacted; third-party service (XToys).
  There is **no automatic pause** (neither by speed nor by time of day) – being in a car or train as a passenger is fine,
  so the responsibility lies with the wearer, which the disclaimer makes explicit.
- **Setup check:** after connecting, Lockation sends one short test action to each toy (every channel); the wearer confirms
  that it reacted. Until confirmed, the connection shows "not verified".

**Toy test (wearer, before a lock and in the demo)**

- A **separate page** (`toys.html`, **implemented**, linked from the guide, the 🎮 Toys card on the main page and the 🎮 Toys tab) lets the wearer try everything
  before a lock: enter the Webhook ID and the toys, then send any action to any toy / channel with an **intensity slider**
  and a duration, a "test all toys" button and a big **Stop all** button. The disclaimer is accepted there as well.
- Nothing is stored on the server: the ID stays in the page (optionally remembered in this browser). The page sends
  **directly from the browser to XToys** (XToys accepts browser requests) – no worker endpoint is involved.
- The toy setup (toys, types, body parts) can be **exported** and later imported when connecting in a lock.
- **Demo:** the same test panel; in addition the option *"Send the demo rules' toy actions to my toys"* (off by default) –
  otherwise demo toy actions are only shown ("🎮 would send pulse 60 % for 30 s – genitals").

**Actions (Lockation → XToys)**

- `POST https://webhook.xtoys.app/<webhookId>` with JSON `{action, toy, channel?, intensity?, delta?, seconds?, pattern?}`.
  `toy` = toy id (the worker resolves body parts to toys); `channel` omitted = all channels of the toy.
- Actions:
  - `pulse`, `wave`, `constant` – pattern at `intensity` for `seconds`;
  - `ramp` – from the current level to `intensity` over `seconds`;
  - `intensity` – **change the level of what is running**: absolute (`intensity`) or relative (`delta`, e.g. +10 / −20),
    within 0–100 % (the wearer's XToys limits apply on top);
  - `shock` – e-stim only (`setShock2`, ≤ 10 s);
  - `stop`.
  `intensity` 0–100, `seconds` 1–3600. The payload never contains zone names, positions or rule texts.
- **Consequence type `toy`** `{action, target: {bodyPart | "all", toyType?, channel?}, intensity?, delta?, seconds?, pattern?}` –
  usable everywhere consequences are (zone actions, forbidden escalation, required missed / success, reward, surprise
  outcomes, missions, hunt, travel, tracking). Example: every forbidden-zone penalty `intensity +10` on the genitals toy –
  the punishment gets stronger the longer the wearer stays. Applied by the worker like ntfy delivery: sent to every
  matching connected toy, in order, logged in the lock history with **full details and a cheeky
  comment** ("🎮 pulse 60 % for 30s (toys – genitals) → Bullet." + "😈 …"). No (matching) toy connected or toy control
  off → skipped and logged. Toy actions are sent even if the wearer has not confirmed the setup check (warning shown).
  Keyholder pushes only for connected / confirmed / emergency stop (high priority – never rate-limited).
- **Keep running** (replaces the former "while inside" zone effect and "effect while outside the required zones",
  2026-11-26): a `play` toy action can, instead of `seconds`, **keep running until the situation ends** –
  `keep: {until, minutes?}`:

  | `until` | Offered for (trigger) | Ends |
  |---|---|---|
  | – (`seconds`) | everywhere | after `seconds` (≤ the toy's maximum) – a one-off action as before |
  | `leave` | triggered by **entering** a zone: zone actions on enter, forbidden-zone penalties, reward, surprise outcome on enter / on release | when the wearer leaves that zone |
  | `return` | triggered by **leaving** / being outside: zone actions on leave, surprise "left too early", required "checking in outside", required "outside during a stay window" | when the wearer is back in that zone (any of the zones for the required rules) |
  | `released` | surprise outcome on enter with a hold | when the hold ends (released, or left too early) |
  | `time` | everywhere | after `minutes` (1–1440), renewed beyond the toy's per-action maximum |

  - `minutes` with `leave` / `return` / `released` = optional **"at the latest after"** cap (otherwise a wearer who never
    comes back keeps it running – apart from the emergency stop).
  - The editor offers only the endings that fit the trigger. In a context without a fitting ending (e.g. edited by hand),
    the action falls back to a one-off `play` with `seconds`.
  - `leave` / `return` / `released` need **background tracking** (validated) – otherwise Lockation would not notice the
    change.
  - **No stacking:** an action that already keeps running (same rule, zone(s), target and pattern) is not started again –
    e.g. a forbidden zone that punishes every 5 minutes starts the effect once.
  - **Stronger over time:** an `intensity` action (absolute or `delta`, e.g. +10 % at every penalty) changes the level of
    the kept-running effects on the toys it targets, and the change **sticks** until the effect ends (renewals use the new
    level). A `stop` action ends the kept-running effects on the toys it targets.
  - Toy control off → not kept (skipped and logged). No toys connected → kept anyway and logged as waiting; it starts as
    soon as the wearer connects while the situation lasts.
- **Mechanics (dead-man's switch):** state `toy.kept[<id>] {label, target, shape, level, until, zoneIds, holdSince?,
  startedAt, endsAt?}` (what should run, with its end condition) and `toy.running[<toyId>:<channel|all>] {source, label,
  shape, level (as sent), sentAt, refreshAt, resumeAt?}` (what runs on each toy channel). After every evaluation the app
  registers new kept actions and intensity / stop changes (`keepToyConsequences`), removes ended ones
  (`pruneKeptToyEffects`) and reconciles (`desiredToyEffects` → `reconcileToyEffects`): each start is a self-ending
  pattern of `TOY_EFFECT_SECONDS` = 300 s, renewed after 240 s (a minute before it ends) via `nextDueAt` (cron), which also
  covers `endsAt`. If Lockation, the network or tracking fails, the toy stops by itself. An explicit `stop` is sent when
  the effect ends, on emergency stop (which also clears `kept`), on disconnect and when the lock ends. Starts, level
  changes and stops are logged, renewals are not.
- **Overlapping effects on the same toy / channel:** a one-off action temporarily takes the toy over and the kept-running
  effect resumes afterwards (`resumeAt`). Two kept-running effects on the same channel → the higher intensity wins.

**Emergency stop and reconnecting (wearer)**

- The wearer can always **disconnect the toys** (button with confirmation). It sends `stop` to all toys, deletes the
  Webhook ID and applies the keyholder's **emergency-stop consequences** (`toy.onEmergencyStop`, optional, e.g. +2 h; empty = free).
  The keyholder is notified, and the history shows it. Using it can never be blocked.
- The wearer may **reconnect** during the same lock (new toys, the disclaimer again, the setup check again). The
  emergency-stop punishment of the earlier disconnect stays applied.
- Changing toys is only possible by disconnecting (= emergency stop) and connecting again.

**Keyholder configuration (🎮 Toys tab)**

- Enable toy control; `onEmergencyStop` (optional; toy actions not allowed); toy consequences in the existing
  consequence editors (target body part / toy type / channel, action, intensity or change, pattern, duration or **keep
  running** with the endings that fit the trigger). The keyholder sees the connected toys.
- Self-locks: allowed – the wearer configures their own rules and still accepts the toy disclaimer.

AC: 1. No toy action during a lock without the accepted toy disclaimer and connected toys. 2. Actions (incl. intensity
changes) stay within 0–100 %; the wearer's limits are their XToys settings. 3. The Webhook ID never appears in any view, log, history or
notification, and the toy test page stores it nowhere on the server. 4. A kept-running effect stops by itself within
its refresh time if Lockation stops refreshing, and an intensity change on it sticks until it ends. 5. Emergency stop always works, sends `stop` to all toys, deletes the ID
and applies `onEmergencyStop`; reconnecting is possible. 6. During a lock nobody can trigger a toy action by hand.

**Later (on hold): liveness check**

- An XToys script can send **outbound messages** over the webhook's WebSocket (`wss://webhook.xtoys.app/<webhookId>`). The
  Lockation script would answer a `ping` with `{action: "pong", toys: [...]}`; the worker checks every *n* minutes (open the
  WebSocket, send `ping`, wait ≤ 10 s, close – no CPU cost while waiting, no Durable Object). Status `online` / `toy
  missing` / `offline`, and an optional **"toy required"** rule (after `offlineMinutes` without a pong: warning, then
  `onOffline`, repeating; off by default).
- To verify first: outbound messages reach a WebSocket client on a *private* webhook; the script can see which toys are
  connected; it keeps working on Android in the background.

**Confirmed (by the project owner, 2026-11-25)**

1. XToys accepts webhook requests sent directly from a browser.
2. The native Android app keeps receiving webhooks in the background and with the screen off.
3. One proxy script can drive several toys and channels independently at the same time (incl. both e-stim channels).

### F7 – Consequences

| type | params | Chaster call |
|------|--------|--------------|
| `add_time` / `remove_time` | `seconds` (1 … 31 536 000) | `POST /sessions/{id}/action` |
| `freeze` | `durationMinutes?` (timed → the cron unfreezes) | action `freeze` |
| `unfreeze` | – | action `unfreeze` |
| `pillory` | `durationMinutes` (5–1440), `reason` | action `pillory` |
| `log` | `message` | custom log only |
| `task` | `task`, `points`, `verificationRequired`, `durationMinutes?` | `POST /sessions/{id}/tasks/assign` |
| `verification_picture` | – | `POST /sessions/{id}/verification-picture/request` |
| `command` | `commandId` (`<slug>.<name>`), `input`, `label?` | `POST /sessions/{id}/actions/{commandId}` (experimental) |

- Every consequence may carry `when` (F3); in lists that don't repeat it has no effect.
- One evaluation writes **one** custom log entry that summarises events and consequences.
- A failing consequence never aborts the others; the failure is recorded and shown to the keyholder.
- `command`: the config page lists the lock's discovered capabilities (or known public manifests before the lock exists).

AC: 1. Each type maps to the right request. 2. Broker commands carry an idempotency key. 3. One failure → the others still
run and the record lists the error.

### F8 – Anti-cheat and verification pictures

`antiCheat`: `maxAccuracyM` (100), `maxFixAgeSeconds` (120), `maxSpeedKmh` (200), `onImplausible`
(`reject` | `reject_and_penalize` | `accept_and_verify`), `implausibleConsequences`, `verificationPicture`
(`never` | `always` | `random`), `verificationProbability` (0.2), `minIntervalSeconds` (60), `liveVerificationEveryHours?`.

- Manual check-ins: rate limit → stale / future timestamp (> 30 s) → accuracy → speed → accept.
  Speed: `max(0, d − acc_prev − acc_now) / max(Δt, 1 s)`.
- Background locations: out of order, older than `maxDelayMinutes`, future, bad accuracy or implausible speed are
  rejected without consequences (no rate limit, no picture).
- `verificationPicture` applies to manual check-ins only. **Live-only locks** (`checkins: auto`) can request a random
  verification picture on average every `liveVerificationEveryHours` (cron-based); the option requires `auto`.

AC: 1. Bad accuracy → rejected, rules not evaluated, state unchanged except `lastAttemptAt`. 2. Too old / future fixes
rejected. 3. An impossible jump is handled per `onImplausible`. 4. `random` uses an injected RNG. 5. Faster than
`minIntervalSeconds` → `rate_limited`. 6. Live verification only with `auto`, at random times around the average.

### F28 – Random scenarios (settings files)

> Status 2026-11-30: implemented. Replaces a first design with an in-page scenario editor and shared places (rejected as
> too complicated to set up).

Up to **30 scenarios** per lock; Lockation draws one, it applies for a while, the next follows.

- **A scenario is a settings file** (F24 export of a normal setup) plus `{id, name, icon?, description?, weight,
  timerMinutes?, showRules, mystery, onStart, onEnd, onGiveUp}`. While active, the **whole file applies** – except `timezone`,
  `privacy`, `disclaimer` and `scenarios`, which come from the lock (`withScenario`). A file's own `disclaimer` /
  `scenarios` are dropped on import.
- **Import:** several settings files at once (each → one scenario, named after the file) or a **pack**
  `{lockationScenarioPack: 1, scenarios}` (export of all scenarios; the demo has an example pack). Invalid files are
  rejected with the reason. A preview (`summarizeScenario`) shows zones with their roles and the rules in use. Per
  scenario: download the file, replace it (metadata stays), delete.
- **Building files outside a lock:** `config.html?builder` – an empty local setup (separate browser storage) with the
  scenario's **name** and optional **description** (`config.meta {name?, description?}`, carried in the file and taken
  over on import; not part of the rules), and "🆕 Start new scenario" next to "⬇ Export scenario". "Download" of a
  scenario writes its name / description back into `meta`.
- **Lock settings** `config.scenarios {enabled, set?, useBase, triggers {atStart, schedule {daily HH:MM | every N h},
  random {avg minutes ± 50 %}, keyholder, wearer}, afterTimer (draw | base), whileBusy (block | end), onForcedEnd,
  trackingFirst, wearerCanGiveUp}`.
  `useBase`: the lock's normal setup applies while no scenario is active (otherwise no zones / rules).
- **Drawing:** weighted, never the same twice in a row. Keyholder: draw / pick / end; wearer: draw while none is active
  (self-locks: only that – picking would defeat the randomness). A scheduled / random draw that cannot replace the
  active scenario is skipped (not caught up); a timer that cannot end now is retried after 5 min.
- **Switching** starts the rules fresh (required deadlines, hunt, missions, surprise zones, travel periods, toy actions
  that keep running); lock start, tracking, toys and counters stay; presence is kept for zones with the same id. A
  running hunt / mission / surprise hold blocks the switch or is ended (`onForcedEnd`). `onEnd` of the old and
  `onStart` of the new scenario apply. Travel periods and "start after N minutes" count from the scenario start.
- **The wearer confirms the places** before scenarios are drawn: all zones and hunt checkpoints of all scenarios (name,
  position, radius – no roles, `placesToConfirm`) on a map and a list; "I know these places and can reach them"
  (`confirmPlaces`). Only scenarios whose places are all confirmed are drawn (`drawableScenarios`, position keys in
  `state.scenario.confirmedPlaces`); a replaced file with new places waits for a new confirmation. With "at the start",
  confirming draws the first scenario. Self-locks skip this. The keyholder sees whether the places are confirmed.
- **Background tracking:** a scenario whose file uses tracking is only drawn once OwnTracks is set up and has sent a
  location (`trackingReady`; also on self-locks). By default (`scenarios.trackingFirst`, on) **no scenario at all** is
  drawn before that as soon as any scenario uses tracking; switched off, the ones without tracking run meanwhile. While the rules that apply have no tracking but some scenario does,
  tracking stays on **without penalties** (settings of the first such scenario, `onHeartbeatMissed: []`), so the 📡 card
  is there, pairing works and the phone keeps reporting. With "at the start", the cron draws the first scenario as soon
  as one becomes drawable (`trackingNeeded` in the view).
- **Giving up:** the wearer may give up the active scenario – always on self-locks, otherwise with
  `scenarios.wearerCanGiveUp`. The scenario's `onGiveUp` applies instead of `onEnd`; running hunts / missions / holds
  end without `onForcedEnd`; then like a timer that ran out (`afterTimer`). Keyholder notice, history entry `gaveUp`.
- **Visibility:** the wearer always sees name, icon, description and timer (lock-page card, push on every draw); the
  rules unless `showRules` is off; **mystery** hides the rules and shows zones without roles. The keyholder sees
  everything plus the next draw time.
- **Storage:** D1 `scenario_sets` (per configuration / shared-lock template, referenced by `config.scenarios.set`) and
  `session_scenarios` (a running lock's own copy, deleted at the session end; migration 0003). Replacing files during a
  lock changes only the lock's copy; if the active scenario changed, the wearer sees the "rules changed" summary.
- **API:** `/api/config/get|save` carry `scenarios`; `/api/scenario {mainToken, action: draw | pick {id} | end |
  confirmPlaces}`. Keyholder notice kind `scenario`.

**Later:** success / failure, unlock after X scenarios, deck mode, reroll tokens (incl. the wheel of
fortune), voting with Chaster login.

AC: 1. An imported settings file applies completely while its scenario is active (timezone / privacy from the lock).
2. Nothing is drawn before the wearer confirmed the places; the confirmation shows no roles. 3. Weighted draws never
repeat the same scenario twice in a row. 4. A draw that cannot replace the active scenario is skipped. 5. A pack
exported from one lock imports into another with all scenarios. 6. Edits of a shared template never change a running
lock's scenarios.

## Self-lock specials (F29–F35)

> Status 2026-11-30: specified with the project owner, implemented one by one (order: F29 → toy vehicle pause → F30 →
> F31 → F32 → F33 → F34 → F35). All of them are ordinary settings, so they also work inside scenario files (F28), on
> self-locks and on locks with a keyholder. F31, F32, F34 and F35 need background tracking (validated; "OwnTracks
> first" of F28 applies).

### F27 addition – toys in a vehicle (implemented; changed 2026-12-01)

> Changed 2026-12-01: the keyholder confirms on the Toys tab **"the wearer never drives a car or rides a bike while toys
> are connected"** (`rules.toy.wearerNeverDrives`). It is required to save with toy control on (⚠ on the tab, Save
> disabled; `checkSave` → 400 `toy_never_drives`); with it **all toy effects also run in a vehicle** (as a passenger:
> bus, train, car). The pause below only applies to settings without the confirmation (older settings). The wearer's
> toy safety notes say so (version 3).

Mode detection of F5 runs whenever background tracking is on, independent of the travel rules. Without the confirmation,
while the mode is `vehicle`:

| Toy action | Behaviour |
|---|---|
| Hot / cold (F32), leash (F31), kept-running effects | paused, continue when on foot / standing again |
| Teasing session (F30) | postponed: starts 5 min after the vehicle ends (a running one stops) |
| One-off toy consequences | skipped and logged ("🎮 skipped – in a vehicle") |
| The wearer's own toy test | still possible |

Implementation: `motionNeeded` (travel rules, or toy control with background tracking), `toysPausedInVehicle` (in a
vehicle and not confirmed); one-off toy consequences are skipped in `apply`, the desired effects are empty in
`syncToyEffects`.

### F29 – Sealed rules (implemented)

`config.seal {enabled, peek {allowed, cost}}` – set before the lock starts, cannot be switched off while it runs.

- **The wearer sees no rules:** the rule summary becomes "🔏 Sealed – the rules are secret"; zones are shown without roles
  (like a mystery scenario) – but everything the wearer has to *do* stays visible: required check-in deadlines, mission
  targets, hunt hints, travel progress, and every **warning** (forbidden zone, vehicle, missing signal) – a warning
  tells what to avoid, which is fair.
- **Outcomes are vague:** lock history entries, Lockation history and wearer pushes say *what it costs*, not *why*
  ("🔏 A sealed rule was triggered: +1 h").
- **Places are confirmed first** (like F28): zones and checkpoints without roles; nothing applies before.
- **Settings page during the lock** (the wearer on self-locks): blocked. With `peek.allowed`, "🔏 Peek at the rules"
  on the lock page opens it for 15 minutes and applies `peek.cost` (e.g. +2 h); logged, keyholder notified.
- The keyholder (on locks with one) sees everything; the seal only hides from the wearer.
- Implementation: `effectiveConfig` (no zones / rules before the confirmation; self-locks skip it), one confirmation for
  the lock's and the scenarios' places (`confirmAllPlaces`, `/api/seal {action: confirmPlaces | peek}`), history /
  log entries reduced to the cost (consequence sources hidden), `settingsOpenForWearer` for the settings page (looking
  only – saving stays closed for the wearer), the seal cannot be removed while the lock runs (`seal_locked`).

AC: 1. A sealed lock shows the wearer no roles, rules or causes – only costs, deadlines, targets and warnings. 2. The seal
cannot be removed during the lock. 3. Peeking applies its cost once per peek and opens the settings for 15 minutes.

### F30 – Random teasing sessions (toys) (implemented)

`rules.toy.tease {enabled, atLeast?: {count, per}, atMost?: {count, per}, activeHours {start, end}, excludeZoneIds,
minMinutes, maxMinutes, target, intensity {min, max}, style: "random" | "build" | "denial", warnMinutes (0 = none)}` –
defaults: at least 2 and at most 4 per day, 09:00–21:00, 5–15 min, style random, no warning. (Until 2026-12-01: "on
average every N min, at most M a day" – converted to at least / at most per day.)

- **Planning** per period of the "at least" row (else the "at most" row): a random number between the limits (a period
  that already started gets only its share of the active time), at random whole-minute times within the active hours
  of the rest of the period, at least one session (+ 5 min) apart. "Per lock": day by day – the rest of the minimum
  spread over the days until the lock's timer end (`endDate`), one a day when the end is unknown. "At most" with another
  unit is a hard cap (a planned session over it is dropped). A session due at the very end of a period still starts.
- A due session waits (retried every 5 min) without toys, inside an excluded zone, **while a toy punishment runs**
  (kept-running toy consequences, the leash – punishments are more important) and – without the "never drives"
  confirmation – in a vehicle. Forbidden zones don't matter (only a punishment running there does).
- Patterns change every minute; *build* rises to the maximum; *denial* rises and stops abruptly before the end.
- Optional warning push `warnMinutes` before. Only the emergency stop ends a session early (its consequence applies).
- A punishment that starts during a session takes over the toys; the session's time keeps running. Hot / cold (F32)
  pauses during a session.
- Logged in the lock history (start / end); no keyholder push per session.
- Implementation: `tease.ts` – `planTeasing`, `evalTease` on every tick (plan, warn, start, drop over the cap or retry
  after 5 min, end), `teaseEffect` (what runs now; deterministic per session and minute, levels in steps of 10 %),
  `teaseDueTimes` (every minute during a session, the planned starts, the next period). `desiredToyEffects`:
  punishments (+ hot / cold) first, else the session, else hot / cold. State `toy.tease {plan, planKey, starts, session?}`.

### F31 – Invisible leash (toys) (implemented)

Zone setting `leash {enabled, startM, maxM, intensity {min, max}, target, shape, windows?}` and zone flag `free`.

- Outside every leash zone, the toy runs with an intensity rising with the distance to the **nearest** leash zone's
  edge: 0 below `startM` (default 200 m), `max` from `maxM` (default 2 km), in steps of 10 %.
- Paused inside any zone marked `free` (e.g. work), outside the optional windows, and in a vehicle.
- Optional time penalties: the existing "keep running until back in the zone" / zone actions on leave.
- Updates with every location (OwnTracks); between locations the last level stays (self-ending patterns as F27).
- Implementation: `leash.ts` – `updateLeash` on every accepted location (the GPS accuracy counts in the wearer's
  favour; state `toy.leash {zoneId, level, at}` – no position), `leashEffect` joins the desired toy effects (windows and
  free zones checked at that moment). Default intensity 10–70 %, pattern wave.

### F32 – Hot / cold with toys (implemented)

A toy guide for a target: `toyGuide {target, shape, startM (2000), maxM (50), direction: "closer" | "farther",
showDistance: "none" | "band" | "metres"}`.

- **Hunt:** new reveal mode `toy` – the current checkpoint guides the toy (and the distance band if shown).
- **Missions:** option "guide by toy" for the mission target; new target type **random point within N km** (for
  "seek" missions) – snapped to a public place of F34 when a place list exists, otherwise a raw point with "can't
  reach – new target" (optional cost).
- `closer`: stronger the closer (0 % at `startM`, max at `maxM`); `farther`: the opposite (find the calm spot).
  Steps of 10 %, updated with every location; paused in a vehicle.
- Arrival / time-out consequences as hunt / missions.
- Implementation: `guide.ts` – `ToyGuideSchema` also has `intensity {min 10, max 80}`; `updateGuide` after the rules of
  every accepted location (state `toy.guide {key, level, at, distance?}`), `guideEffect` only for the current target
  (key `hunt:<index>` / `mission:<id>`; a mission guide wins over a hunt guide). Mission settings `guideByToy`,
  `toyGuide`, `randomPoint {enabled, withinKm 2, radiusM 50, chancePercent 50, onNewTarget}`; state
  `mission.active.point`; wearer action `newTarget`. A secret spot is hidden from the wearer only when the toy guides.
  Snapping to F34 places follows with F34.

### F33 – Intensity curve (implemented)

`config.escalation {enabled, driver: "time" | "violations" | "both", everyHours (24), everyViolations (3), stepPercent
(20), maxLevel (5), cleanHoursDown?, applies {penalties, toys, missions, deadlines, travel}}`.

- The lock has a level 1 … max. It rises every `everyHours` of lock time and / or every `everyViolations` penalties;
  optionally one level down after `cleanHoursDown` without a penalty.
- Per level +`stepPercent`: time penalties larger, toy intensities higher (still capped by XToys), random missions /
  teasing more often, required intervals and forbidden timings shorter, required distances longer.
- The wearer sees "📈 Level 3 of 5" (not when sealed). Level changes are logged.
- Implementation: `escalation.ts` – `escalatedConfig(config, level)` is part of the effective config (after the scenario
  and before the seal): `add_time` in every consequence list ×f, toy play / shock intensities and positive intensity
  changes ×f (max 100), teasing / leash / guide intensities ×f, mission and teasing intervals ÷f, required intervals and
  forbidden timings (also per zone) ÷f, required travel km ×f – with the schema minimums. `updateEscalation` runs in
  `finish` (penalty sources as in the keyholder's penalty notice); state `escalation {level, stepAt?, violations,
  lastPenaltyAt?, changedAt?}`; `escalationDueTimes` wakes the cron for the time step and the clean stretch. Settings in
  a new tab "📈 Curve"; default driver both, every 24 h / 3 penalties, +20 %, max 5.

### F34 – Geo dares from the map (implemented)

Places from OpenStreetMap as mission targets: `rules.mission.mapPlaces {enabled, area {lat, lng, radiusKm},
categories, places [{id, name, lat, lng, category}] (≤ 100)}`.

- **Places** (≤ 100, stored with the settings; listed under the target zones on the Missions tab) – two ways, from the
  browser, no live position ever sent:
  1. **Tap the map** – on the Missions tab (geo dares on) the map shows the dare places; a tap or an address found adds
     an own place (`category: custom`, renamable). Places are moved, resized (own `radiusM` 20–300 m, else the shared
     arrival radius) and deleted on the map like zones; the zones are hidden there (optionally shown: resizable and deletable, not
     movable).
  2. **Search by name / word** around a zone (Photon, `photon.komoot.io` – OpenStreetMap data, fast; it matches names,
     so it can't list "all cafés"): results without streets, stops, utilities (`isDarePlace`) and the usual exclusions,
     within the radius, nearest first; added one by one or all.
  (Loading whole categories from the Overpass API was removed – the public server was too often busy. Settings
  files may still carry `categories`; it is ignored.) The reachability check (F17) still uses Overpass: `overpass.ts`
  retries a busy server (502 "all query workers are busy") with growing waits (2 / 4 / 8 s), then a second public server;
  a real error (e.g. 400) is not retried.
- **Never offered by the search:** schools, kindergartens, childcare, playgrounds and similar (by tag and by name).
- **Use:** missions pick zones and / or map places (random, scheduled, sent by the keyholder, as a consequence – new
  consequence `dare`); at the place: arrive, optionally stay N min, optional verification picture, optional toy pulse.
- No opening-hour logic – the mission's active hours (e.g. 09–20) cover it.
- Implementation: `mapPlaces {enabled, area?, categories, places, radiusM 60, chancePercent 50, stayMinutes 0,
  verificationPicture}`; the mission target is `mission.active.point {…, name, placeId}` (+ `arrivedAt` for the stay –
  arrival by the deadline, the stay may end after it; leaving resets it); keyholder `send` with `place:<id>`; consequence
  `{type: 'dare', minutes?}` – handled by the app (`startDare` in `finish`), never sent to Chaster. The search is
  `searchPlaces` in `apps/web/src/lib/map-places.ts` (exclusions by tag and by name, nearest 40 per search); a place's
  own `radiusM` (resized on the map) overrides the shared arrival radius. F32 secret spots snap to a
  map place in range.

### F35 – The key hunt (implemented)

`config.keyHunt {enabled, start {mode: "timerEnd" | "after" | "at" | "random" | "keyholder", afterHours?, at?,
randomFromHours?, randomToHours?}, target {source: "zones" | "random" | "mapPlaces", zoneIds?, minKm, maxKm, from:
"home" | "position"}, reveal: "circle" | "distance" | "direction" | "toy" | "hints", circle {startM, endM, shrinkMinutes},
timeLimitMinutes?, onFail, newTargetOnFail, picture, reroll {allowed, cost}, wearerCanGiveUp, night {start, end}}`.

- **Unlocking is blocked** (`reasonsPreventingUnlocking`) from the lock start until the key is found.
- **Start:** when Chaster's timer runs out (`endDate` / `isReadyToUnlock`), after N hours, at a fixed time, at a random
  time in a window, or by the keyholder (not on self-locks). A start inside the night window moves to its end.
- **Target:** a random predefined zone, a random point within `minKm`–`maxKm` (snapped to a public place of F34 when
  available), or a map place; from Home or the current position.
- **Reveal:** a circle that shrinks over time (default), distance only, direction, hot / cold with toys (F32), or hints.
- **Failure:** after the time limit `onFail` (e.g. +2 h) and optionally a new target. "Can't reach – new target" with
  `reroll.cost`. Optional verification picture on arrival. Maximum distance and the night window protect the wearer.
- **Giving up** (`wearerCanGiveUp`, default on – like the scavenger hunt): the wearer may give up the running hunt. It
  counts as failed: `onFail` is applied once, the hunt ends (`givenUp`) and no longer blocks unlocking; the keyholder
  is told. Not before the hunt has started.
- The key hunt ends the lock's Lockation part: once found, the blocker is removed and the keyholder is notified.
- Implementation: `keyhunt.ts`; extra settings `target.homeZoneId?`, `radiusM` (50), `toyGuide` (reveal toy, F32),
  night default 22:00–07:00, circle 2000 → 150 m in 60 min (centre offset from the key, moving onto it as it shrinks).
  State `keyHunt {status waiting|active|found|givenUp, startAt?, startedAt?, target?, targetAt?, circleOffset?, dueAt?,
  lastHint?, failures, rerolls, foundAt?, givenUpAt?}` – distance / direction / hints are computed at each location (no position
  kept). The timer end comes from Chaster's `lock.endDate` (`EvalContext.lock.endsAt`); "keyholder" on a self-lock
  starts at the timer end. `/api/keyhunt {action: start | newTarget | giveUp}`; the keyholder (not on self-locks) sees the key
  on the map. The key hunt is lock-wide (kept with scenarios).

### Unified limits (2026-12-01)

Every "how many / how far per time" setting uses the same form: **"at least / at most [N] per [hour · day · week ·
lock]"** – hour, day and week by the calendar in the lock timezone (full hour, midnight, Monday 00:00), lock = the whole
lock (`periods.ts`: `CountLimit {count, per}`, `KmLimit {km, per}`, `periodKey`, `periodBounds`, `countInPeriod`).

| Where | Setting |
|---|---|
| 🎯 Missions | goals: at least / at most (two rows); declines without penalty |
| 😈 Teasing | at least / at most sessions (replaces "on average every") |
| 🏆 Reward | at most – all zones; per zone its own "at most" |
| 🚶 Travel | at least X km (required), at most X km count (goals), allowed up to X km (forbidden vehicle) |

The first, partial period of a lock is never checked against an "at least" row; "at least … per lock" blocks unlocking
(missions, travel). Older settings load with the closest equivalent (`migrateConfig`). Frequencies ("random missions on
average every …", scenario draws) and the hunt's random route size stay as they are.

### Settings page UX (2026-12-01)

- **Number fields** can be cleared and retyped ("2" → "" → "10"): every valid number is passed on while typing, the
  range is only enforced when leaving the field; an empty required field goes back to its value (shown as
  placeholder).
- **Durations in one box, typed like a timer** – digits come in from the right (`130` → 1:30, `10230` → 1d 02:30),
  backspace removes the last one; tidied up and kept in range when leaving (`0:90` → 1:30). Also for *add / remove
  time*, freeze, pillory and timed tasks. Hour fields: `106` → 1d 06 h. Stored values unchanged (`DurationBox`).
- **❄️ Freeze until leaving** – `freeze.until: 'leave'` (offered where "until leaving" makes sense: forbidden penalties,
  *when entering* a zone, reward / surprise zones). Applied with an *enter* context it sets `state.freezeHold {zoneIds,
  forbidden, since}`; `releaseFreezeHold` (on every observation and tick) unfreezes once none of the zones holds the
  wearer – for a forbidden source also when none is forbidden any more (window over; `nextDueAt` wakes at the window
  end). `durationMinutes` is then "at the latest" (`freezeUntil`). Any *Unfreeze* clears the hold. Without an enter
  context it is a plain freeze.
- **Settings file** – two icon buttons in the page header (export ↓ / import ↑; text as tooltip and `aria-label`); the
  result shows as a small popup under them.
- **Distances in one box** – m below 1000 m, km (decimals) from 1000 m, the same focused or not; a typed number counts
  in the unit shown when the box was entered, a typed `m` / `km` after it wins; tidied when leaving (`DistanceBox`; no
  unit switch).
- **Every zone / checkpoint has ● (move); the selected one also ◇ (size) and 🗑** – both exactly on the circle's line,
  ◇ 15 px above and 🗑 15 px below the east point (on circles smaller than that on screen: top / bottom), kept there
  while zooming; they lie above the ●. Tapping a zone or its ● selects it.
- **🗑 on the selected zone / checkpoint / dare place** (white on red, on the east edge just below the ◇) – one tap deletes it, no
  confirmation; a rule left without zones switches off.
- **Duration placeholder** `d hh:mm` (hours fields `d hh`).
- **Log only** starts empty with a placeholder (the message is required).
- **Zone size on the map** – the selected zone / checkpoint has a ◇ handle on its edge: dragging it (mouse or touch)
  changes the radius, shown live, in steps of 5 m (10 m above 1 km), within 20 m – 50 km.
- **The settings file** (export / import) is a bar at the bottom of the page (also inside Chaster), no tab.
- **Problems outside the settings** – the disclaimer, the toys' "never drives" confirmation, unconfirmed "hard to reach"
  places – show like setting problems: ⚠ on their tab, in "problems to fix", Save disabled.
- **The last zone of a type** deleted or changed: its rule switches off (required: ✋ and 📡 too), with a note.
- **The toys' "never drives" confirmation** sits at the top of the Toys tab (like the disclaimer on the Zones tab).

### Data removal when a lock ends (2026-12-01)

When Chaster reports a lock as no longer running (`extension_session.updated` with a status other than `locked`, or a
due tick finds it unlocked / gone) or deleted (`extension_session.deleted`), the worker stops the toys and deletes
everything it stored for the session at once: history, device credentials, notification topics, due entry, sent
markers, toy webhook, scenario link. A daily check during a full cron pass looks at every stored session and removes
the data of locks that ended without a message (`cleanupEnded`).

---

## Location sources

### F14 – Background tracking (OwnTracks) and check-in mode

Web pages can't track in the background, so Lockation accepts positions from **OwnTracks** (iOS / Android) in HTTP mode.

`tracking`: `enabled`, `checkins` (`both` | `auto`), `heartbeatMinutes` (default **20**, min 15), `onHeartbeatMissed`,
`maxDelayMinutes` (120), `owntracksMode` (`auto` | `move` | `significant`), `quietHours?`, `warnBeforeMinutes?`.

**Check-in mode** ("How is the location collected?"):

| Setting | Meaning |
|---|---|
| tracking off | **Manual check-ins** only |
| tracking on (default) | **Manual check-ins + background tracking**: OwnTracks reports in the background, the wearer can always tap Check in too |

Since 2026-12-01 there are only these two modes: the former "background tracking only" (`checkins: auto`, no check-in
button) is gone – old settings load as *manual + background*. Background locations never meet a manual check-in deadline
(F2); random verification pictures (`antiCheat.liveVerificationEveryHours`) work with any lock with tracking.

**Pairing.** *Set up background tracking* creates device credentials (random username/password; D1 stores only the
SHA-256 hash) and returns `owntracks:///config?inline=<base64 .otrc>` (mode 3, worker URL, auth, `monitoring`,
`locatorInterval`) plus a QR code. Re-pairing revokes the old device; *Stop* deletes it (the missing-signal rule keeps
running). The setup is **confirmed by a manual send**: the status becomes *connected* only after the first location with
trigger `t: "u"` (user tapped publish) since pairing (`verifiedAt`). Automatic locations are evaluated meanwhile
(`receiving`); the setup panel polls every 5 s and shows "Setup complete". The guide explains *Allow external
configuration* on iOS.

**OwnTracks mode.** `auto` → *move* (`monitoring: 2`) if the missing-signal time is < 60 min, forbidden zones exist or the
report interval is < 300 s; else *significant* (`monitoring: 1`). Report interval (move mode) = half the shortest required
interval when background locations count, clamped to 120–300 s. A change is pushed with `setConfiguration`
(`monitoring` + `locatorInterval`) in the next response, so no re-pairing is needed.

**Ingest** (`POST /track/owntracks`, Basic auth with device credentials): `location` → observation; `transition` → presence
change for the zone or checkpoint named in `desc` (plus an observation if it has coordinates); other types ignored. The
response carries `setWaypoints` when zones / visible checkpoints changed, and/or `setConfiguration`.

**Evaluation.** Every authenticated message is a heartbeat. Rules are evaluated at observation time. Presence uses
hysteresis (enter = inside per match mode; leave = clearly outside). A tracked observation is recorded in history only if
it changed presence, triggered consequences or advanced the hunt.

**Missing signal.** If no location arrives by `nextHeartbeat`, `onHeartbeatMissed` applies (`when` scheduling, ≤ 10 per
tick, key `heartbeat:<deadline>`) and the deadline advances. The first deadline is session start + heartbeat, so tracking
that is never set up is penalised too. Quiet hours: no penalty or warning inside; a deadline inside moves to the end + one
full period. Warning `warnBeforeMinutes` (10 ≤ N < heartbeat) once per period, only while `now < nextHeartbeat` (a late cron
skips it). The tracking card shows a live countdown to the next expected location (`signalDueAt`) and the delay.

**Status:** `not_set_up` | `waiting` (paired, not confirmed) | `connected` (confirmed, location within the missing-signal
time) | `no_signal`.

AC: 1. Pairing link is valid base64 JSON with mode 3, worker URL, monitoring and interval; re-pairing revokes old
credentials. 2. Wrong credentials → 401. 3. Hysteresis keeps presence on the border. 4. Background locations count as
required check-ins and are never wrong guesses. 5. Old / out-of-order locations are ignored but count as heartbeat.
6. Missed heartbeat once per interval; quiet hours and warning rules. 7. Waypoints pushed only on change, never hidden
checkpoints. 8. `setConfiguration` pushed once after a mode / interval change. 9. Status `connected` only after a manual
send from the current pairing. 10. `auto` rejects manual check-ins with 403 and no history. 11. The delete webhook removes
the device.

---

## Notifications and communication

### F22 – Notifications (ntfy)

- Delivery via **ntfy** (free app). *Set up warnings* (wearer) / *Set up notifications* (keyholder) creates a random secret
  topic per session and audience and sends "✅ Lockation test notification". The topic is shown with **Copy topic**;
  `ntfy://` links are understood only by the Android app, so the *Open in ntfy* button (`ntfy://host/topic`) shows on
  Android and the QR code (same `ntfy://` link) on Android and desktops; on iPhone the steps say "ntfy → ＋ → paste"
  (`detectPlatform`, iPadOS counts as iPhone);
  *Send test* (`/api/notify/test`) sends another; *Stop* deletes the topic; the delete webhook removes it with the session.
- The worker posts with the `NTFY_TOKEN` account token (`Authorization: Bearer`); base URL `NTFY_BASE` (default
  `https://ntfy.sh`). Without the token, notifications are off and the UI hides the setup.
- **Wearer:** forbidden-zone warnings, required-deadline warnings, missing-signal warnings, rules changed. High priority for
  "penalty in < 5 min"; the click URL opens the check-in page. Every warning is also written to the lock history.
- **Keyholder** (switchable, defaults): penalty [on], forbidden zone entered [on], tracking set up / stopped / missing signal
  [on], required missed [on], required done [off], hunt events [on], reward [off], verification picture [on]. At most one
  per event type and zone per 5 min; bursts in one evaluation are combined. Self-locks: only the wearer setup is offered.
- Texts contain zone names and consequences, **never coordinates**; hidden hunt checkpoints are not named to the wearer.

AC: 1. Subscribe / test / unsubscribe; 409 without subscription, 503 without token. 2. Per-event switches, combining,
rate limit. 3. No coordinates in any text. 4. Topics removed on delete.

### F23 – Configuration changes during a lock

Changes apply immediately. On save with a running session, `diffConfig(old, new)` summarises them (zones added / removed /
moved / resized, roles, rules on/off, timings, consequence lists changed) and the worker writes the summary to the lock
history, notifies the wearer (ntfy) and stores it as `rulesChanged`. The wearer's page shows "Rules changed <time>" with
the summary until acknowledged (`/api/notice/ack`). Hidden checkpoints appear only as "hunt checkpoints changed".

AC: 1. Diff text per change type; nothing for identical configs. 2. Hidden checkpoints not revealed. 3. Log + notification
+ notice on save; ack clears the notice.

---

## Pages

### F10 – Main page (wearer and keyholder)

- **Wearer:** *Check in* button (unless `auto`); status cards: required deadlines per zone with countdown, forbidden visits
  with the next penalty, hunt progress / map / controls, travel, tracking, notifications, last result; rule summary
  (forbidden zones listed so the wearer knows the rules, today's windows); privacy setting; rules-changed notice.
- **Live position:** while the page is open, `watchPosition` shows the wearer's position locally (starts automatically
  only if permission is already granted, otherwise via *Show my current location*). Nothing is sent by itself.
- **Last reported position** (`lastPosition`): always for the wearer (rounded and flagged `approximate` in zone-only mode);
  for the keyholder only with exact sharing, otherwise the names of the zones the wearer is in.
- **Keyholder:** same status read-only, history (map with exact sharing), failed consequences, hunt controls,
  notifications, link to the configuration.
- Geolocation errors show actionable help (iOS location settings); a fallback opens the page in a new tab when the iframe
  may not use geolocation.

AC: 1. The hash token (URI-encoded JSON) is parsed. 2. Role-specific rendering. 3. Help for geolocation error codes 1/2/3.
4. `lastPosition` visibility rules.

### F11 – Configuration page

- Tabs: Zones, Required, Forbidden, Reward, Travel, Hunt, Tracking, Notifications, Anti-cheat, Privacy; the settings file (export / import) is a bar at the bottom of the page, also inside Chaster.
  Leaflet map (OSM) with address search (Nominatim), click to add, drag, radius slider; role badges and colours; 🕑 badge for
  zones with windows; per-zone expandable editors in the rule tabs; consequence list editor with `when` where lists repeat.
- **Inline validation:** the shared zod schema runs live; each issue is shown next to its field (and the tab is marked),
  not as a list on top.
- **Disclaimer gate (F18):** until accepted, the disclaimer box is shown on the Zones tab only and no zones or checkpoints
  can be added; afterwards it disappears.
- **Settings import / export (F24):** export of the whole configuration as JSON; import validates it and keeps the current
  disclaimer acceptance. **Also while the lock runs** (2026-11-29): the lock page offers "💾 Export settings" in the rules
  card – keyholder only, or the wearer of a self-lock, because the file contains what is hidden from the wearer (surprise
  outcomes, hidden checkpoints, …); `POST /api/config/export {mainToken}` → `{config}` (without `disclaimer`), 403 for the
  wearer of a lock with a keyholder.
- postMessage protocol: `capabilities` on load; on `partner_configuration_save` → `save_loading`, then `save_success` or
  `save_failed` (validation errors, unconfirmed reachability, disclaimer). Messages only from `window.parent` (and
  `VITE_CHASTER_ORIGINS` if set).

AC: 1. Sends `capabilities` on load. 2. Valid → `save_loading` + `save_success`; invalid → `save_failed` and inline
errors. 3. Foreign origins ignored. 4. No places before the disclaimer is accepted. 5. Export → import round-trip yields the
same config; invalid files are rejected.

### F18 – Disclaimer

- `docs/guide/disclaimer.md` (version 1): beta, no warranty, own responsibility, safety first (emergency unlock, never follow
  a rule into danger), GPS inaccuracy, adults with consent, not affiliated with Chaster, third-party services, MIT licence.
  Linked from docs sidebar and footer, app footers, the wearer's rule summary, the Chaster configuration description and
  the README. Contact: GitHub issues.
- Config `disclaimer {version, acceptedAt}`: required on save (page, worker `400 disclaimer_required`, demo), optional on
  read. Bumping `DISCLAIMER_VERSION` asks again on the next save.

AC: 1. Save without acceptance refused everywhere. 2. With acceptance stored. 3. Configs without the field still parse.

### F12 – Lock page integration (metadata)

After each evaluation the worker sets `homeActions` (one action `checkin`: "GPS check-in", description with the earliest
deadline or status, badge `!` when overdue or not set up) and `reasonsPreventingUnlocking` (hunt open with
`blockUnlockUntilComplete`, a check-in overdue whose rule has `blockUnlock`, key hunt, mission goals).

AC: the metadata reflects the state after each evaluation.

### F19 – Mobile layout and access control

- Designed for Chaster's extension frame: **max. 618 px** wide, down to ~360 px; no horizontal page scroll; the config tab
  bar scrolls on its own. The pages load the **iframe-resizer** child script so Chaster grows the iframe to the page height.
- All main-page and configuration endpoints accept only the roles `wearer` and `keyholder` (`403 not_allowed` otherwise,
  without zone or position data).
- Custom log entries name zones ("Entered *Bar*"); this is accepted.

AC: 1. Other roles get 403 without data. 2. Layout has no horizontal overflow at 360 px.

### F13 – Demo mode

`?demo` on the main or config page runs the full UI against the in-browser demo backend, which uses the same application
service from `packages/core` as the worker (localStorage persistence). The demo bar switches the role (wearer /
keyholder), resets the demo around the current position, links to the config page and shows the simulated Chaster lock
history. Positions: real GPS, or a **map click as fake GPS**; with tracking on, a toggle makes map clicks send fake
background locations (a click inside a zone is a normal map click where zones aren't selectable).

**Demo controls** (second row of the demo bar, added 2026-11-30):
- **Self-lock** switch: the demo lock becomes a self-lock (`isSelfLock`) – no keyholder view, keyholder-only actions are
  gone, "keyholder starts" becomes "timer end", and the settings page belongs to the wearer (blocked while sealed,
  like the worker).
- **⏰ Timer:** "ends now" / "in 1 h" / "no timer" – Chaster's `lock.endDate` (`lockEndsAt`, e.g. the key hunt's start).
- **⏩ Skip time** (+10 min, +1 h, +1 day): the demo clock moves forward; the simulated cron runs at every due time on
  the way (`nextDueAt`, at least one minute apart), so teasing sessions, deadlines, mission goals, … happen as in a real
  lock. The page clock (`lib/clock.ts`) follows, locations are stamped on the demo clock. "Reset around me" sets the
  clock back to real time.

AC: 1. Demo works without Chaster and worker. 2. Map clicks produce check-ins / background locations through the same engine.
3. Skipping time runs every due cron step in between.

### F9 – Privacy

`privacy.coordinates: zone_only` | `exact` (default since 2026-11-30; the wearer sees it before accepting and can switch to zones only at any time).
- `zone_only`: history stores zones, accuracy and outcome, no coordinates; the state keeps the last position rounded to 3
  decimals (~110 m) for speed and travel. **Exception (decided 2026-11-30):** the movement detection of F5 (travel rules,
  and the toy vehicle pause of F27) keeps its reference point (`travel.motion.anchor` / `candidate`) **exact** – rounding
  would make walking distances and the vehicle detection inaccurate. It is one point (the last counted position), never
  shown to anyone, replaced with every counted location and deleted with the lock data.
- `exact`: history stores coordinates; the keyholder sees them on a map.
- The wearer can downgrade to `zone_only` at any time (redacts history; cannot be undone during the session); nobody can
  upgrade during a session.
- `extension_session.deleted` purges history, devices, topics and due entries.

AC: 1. Zone-only record has no lat/lng. 2. Downgrade redacts. 3. Upgrade during a session → 403. 4. Delete webhook purges.

---

## Feature ID mapping

| ID | Topic | Where now |
|----|-------|-----------|
| F1 | Zones and geofence matching | F1 (incl. roles, per-zone match mode) |
| F2 | Required check-in | F2 (per-zone deadlines, stay windows) |
| F3 | Forbidden zones | F3 (escalation timeline) |
| F4 | Reward zones | F4 (per zone) |
| F5 | Travel: on foot and by vehicle | F5 |
| F6 | Scavenger hunt | F6 (reveal, order, start / pause / end) |
| F7 | Consequences | F7 (`when` scheduling) |
| F8 | Anti-cheat | F8 (incl. live verification pictures) |
| F9 | Privacy | F9 |
| F10 | Main page | F10 |
| F11 | Configuration page | F11 |
| F12 | Lock page metadata | F12 |
| F13 | Demo mode | F13 |
| F14 | Background tracking | F14 |
| F15 | Curfew | removed – replaced by stay windows (F2) and forbidden windows (F3) |
| F16 | Live tracking only (removed 2026-12-01) | F14 – two modes: manual / manual + background |
| F17 | Reachability check | F17 |
| F18 | Disclaimer | F18 (gate in F11) |
| F19 | Mobile layout, live position, tracking status, access control | F19, F10, F14 |
| F20 | Configuration v2 | spread over F1–F8, F14, F22 |
| F21 | Zone actions | F21 (new) |
| F22 | Notifications | F22 (new ID) |
| F23 | Configuration changes during a lock | F23 (new ID) |
| F24 | Settings import / export | F11 (new ID) |
| F25 | Surprise missions | F25 (new) |
| F26 | Surprise zones | F26 (new) |
| F27 | Toy control (XToys) | F27 |
| F28 | Random scenarios (settings files) | F28 |
| F29 | Sealed rules | F29 |
| F30 | Random teasing sessions | F30 |
| F31 | Invisible leash | F31 |
| F32 | Hot / cold with toys | F32 |
| F33 | Intensity curve | F33 |
| F34 | Geo dares from the map | F34 |
| F35 | The key hunt | F35 |
