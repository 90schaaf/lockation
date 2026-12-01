# Self-lock specials

Features that make locks – especially self-locks – exciting: you don't know your own rules, toys react to where you
are, and the end of the lock becomes an adventure. All of them are ordinary settings, so they also work inside
[scenario files](./scenarios).

## 🔏 Sealed rules

Settings page → **🔒 Privacy → 🔏 Sealed rules**.

- The wearer sees **no rules and no causes** – only what something **costs**, what they have to **do** (check-in
  deadlines, mission targets, hunt hints, travel progress) and every **warning** (forbidden zone, vehicle, missing
  signal). Zones appear on the map without their roles.
- The lock history and the wearer's history say *what it cost*, not *why*: "🔏 A sealed rule was triggered: +1 h".
- **Before anything applies**, the wearer confirms the places (names and positions only) on the lock page. On
  self-locks this step is skipped – you made them.
- **Peek** (optional): "🔏 Peek at the rules" on the lock page opens the settings page for 15 minutes – to look, not to
  change – at the cost you set (e.g. +2 h). The keyholder is told.
- On locks with a keyholder, the keyholder still sees everything.
- Set the seal **before the lock starts** – it cannot be removed while the lock runs.

## 😈 Random teasing

Settings page → **🎮 Toys → 😈 Random teasing** (needs toy control).

- **How many:** *at least [N] per [unit]* and / or *at most [N] per [unit]* (hour, day, week or lock). Lockation spreads
  them at random times within the active hours – a day that already started gets only its share; "per lock" is spread
  over the days until the lock's timer ends. A toy session starts by itself on the toys you choose (body part / type),
  between the intensities you set.
- **Styles:** *random* (patterns change every minute), *build* (rises to the maximum), *denial* (rises, then stops
  abruptly before the end).
- Optional warning push some minutes before – or none, as a surprise.
- **Punishments come first:** while a toy punishment runs (e.g. "vibrate until you leave the bar", or the leash), a due
  session waits; a punishment that starts during a session takes the toys over (the session's time keeps running).
- Never inside the zones you exclude (e.g. work) – the start then waits. Without connected toys nothing happens. In a
  vehicle only with the "never drives" confirmation (see [Toys](./toys#vehicles)).
- Only the emergency stop ends a session early (its consequence applies). Start and end are in the lock history.

## 🔗 Invisible leash

Settings page → **📍 Zones → a zone → 🔗 Invisible leash** (needs toy control and background tracking).

- Outside the leash zone the wearer's toy runs – nothing up to *start* metres from the edge (default 200 m), then
  stronger with the distance, the maximum from *max* metres (default 2 km), in steps of 10 %.
- With several leash zones the **nearest** counts. Optional time windows (e.g. only evenings).
- Mark zones where the leash **rests** (e.g. work): "The leash rests while the wearer is in this zone".
- The level updates with every location; between locations it stays.
- Time penalties for being away: use the zone's "when leaving" actions (e.g. *keep running until back*).
- Privacy: only the level is kept, never the position.

## 🔥 Hot / cold with toys

Needs toy control; background tracking recommended (the guide updates with every location).

- **Scavenger hunt:** Reveal → **Hint + 🎮 toy guide**. The checkpoints stay secret; the wearer's toy guides them to the
  next one (in any order: the nearest open one).
- **Surprise missions:** **🎮 Guide by toy** – the toy guides the wearer to the mission target. Ticking it also switches
  on 🎮 Toys; switching Toys off unticks it.
- **Secret spots:** random missions may go to a **random point** within *N* km of the wearer (no zone needed). With the
  toy guide it stays hidden (seek), otherwise it's on the map. A random point can be unreachable (private ground,
  water) – the wearer can ask for **a new spot**, at the cost you set.
- **Direction:** *hot / cold* (stronger the closer – nothing beyond *start*, the maximum within *maximum*) or *find the
  calm spot* (the opposite). Optionally the distance is shown – roughly or in metres.
- Paused in a vehicle. Only the level (and the distance, if shown) is kept.

## 📈 Intensity curve

Settings page → **📈 Curve**.

- The lock has a **level** from 1 to the maximum (default 5). It rises every *N* hours of lock time and / or every *N*
  penalties; optionally it falls one level after a clean stretch without a penalty.
- Each level makes the rules **stricter** by a percentage (default 20 %) – choose what: time penalties (every "add
  time" is longer), toy intensities (still capped by the limits in XToys), random missions and teasing more often,
  shorter check-in intervals and forbidden-zone timings, longer required distances.
- The wearer sees "📈 Level 3 of 5" on the lock page (not with sealed rules); the rules summary shows the rules of the
  current level. Level changes are in the lock history.

## 🗺️ Geo dares

Settings page → **🎯 Missions → Targets → 🗺️ Also places (geo dares)** (needs surprise missions). The places are listed
right under the target zones.

- **Add places** (up to 100, stored with the settings – nothing is looked up during the lock), two ways:
  - **Tap the map** on the Missions tab (or use the address search above it): each tap adds a place right there. You
    can rename it in the list. Always works. On the map each place can be moved (●), resized (◇ – its own arrival
    radius) and deleted (🗑) like a zone. The zones are hidden there; "Show the zones too" shows them – tap one to
    resize or delete it (they can't be moved there).
  - **Search** by name or word around one of your zones (e.g. "café", "museum", "Belvoirpark") and add the results one
    by one or all at once. Streets, stops, taxi stands and the like are left out.

  Only a zone's position and the search word are sent, never a position of the wearer. Remove places you don't want.
- **Never offered by the search:** schools, kindergartens, childcare, playgrounds and similar.
- Random missions go to a map place for the share you set; the keyholder can also send the wearer to one.
- At the place: arrive in time – optionally **stay** N minutes (leaving resets the stay) and send a **verification
  picture**. A toy pulse: add it to "Arrived in time".
- **🎯 Dare** is also a consequence anywhere (e.g. entering a forbidden zone): it starts a mission to a random map place
  right away – unless a mission is running.
- Secret spots (hot / cold) are snapped to a map place when one is in range.
- Opening hours are not checked – the mission's active hours (e.g. 09–20) cover it.

## 🔑 Key hunt

Settings page → **🔑 Key hunt**.

- **Unlocking is blocked** from the lock start until the wearer has found the key – also when Chaster's timer has run
  out.
- **Start:** when the lock's timer runs out (default), after *N* hours, at a fixed time, at a random time in a window,
  or when the keyholder starts it (on self-locks: at the timer end). Never at night – a start inside the night window
  moves to its end.
- **Where:** a random point *min*–*max* km from home or from where the wearer is (snapped to a map place of the geo
  dares when one is in range), one of the zones, or a map place.
- **How to find it:** a circle on the map that shrinks over time (default – it always contains the key), the distance,
  the direction, hints, or the toy (hot / cold).
- **Time limit** (optional): not found in time → the penalty, and the key moves (new time limit). "Can't reach it" moves
  the key at the cost you set. Optional verification picture on arrival.
- **Giving up** (on by default): the wearer may give up a running hunt with **🏳 Give up**. It counts as failed – the
  "not found" penalty applies – and the hunt no longer blocks unlocking.
- The keyholder (not on self-locks) sees the key's place on the map; the wearer never does. When the key is found, the
  blocker goes and the keyholder is told.
