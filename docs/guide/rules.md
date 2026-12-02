# Rules explained

Every zone has one or more **roles**: *required*, *reward* and *surprise* combine freely; *forbidden* only with *required* (at set times that never overlap its stay-inside times); or *neutral* (no role). The role decides which
rule a zone belongs to; each rule has its own tab with settings for the whole rule and, per zone, settings that override them.

All rules are evaluated at every **accepted** check-in or background update, in this order: scavenger hunt → required →
"must stay inside" windows → forbidden → reward → travel. One location can trigger several rules. The server also runs every
minute for time-based things (deadlines, warnings, forbidden-zone penalties while you stay inside).

## Required zones

A required zone can have two kinds of rules, each with its **own switch** on the ⏱ Required tab: ✋ manual check-ins
and 📡 stay inside. While a switch is off, its settings – the global ones and those of each zone – are hidden and don't
apply (they are kept). The settings page shows for every zone, in one sentence, what is required there, and an overview at
the top ("2 check-in deadlines: Home or Work every 4 h · Gym every 24 h. 1 automatic rule:
CSS (stay inside).").

### ✋ Manual check-ins – the wearer taps "Check in"

*"Tap 'Check in' inside the zone at least every 4 hours."* Only taps count – background locations **never** meet a
check-in deadline. Works with and without background tracking.

- **The global rule** (when ✋ is on): one interval, one **shared deadline** for all zones that follow
  it. A check-in in **any** of them resets it – Home and Work following the global rule means *"check in at Home **or**
  Work every 4 h"*.
- **Per zone** you choose: **follow the global rule** (default), **own rule** (its own deadline, interval, times and
  consequences – e.g. *Gym once every 24 h*, in addition) or **no manual check-ins here** (e.g. a zone that only has
  "stay inside" windows).
- **Active hours** (optional): the deadline clock only runs inside them. *Every 2 h, 08:00–22:00*: after a check-in at 21:00
  the next one is due at **09:00** the next day. Without active hours a rule runs **around the clock** – the settings check
  warns about short intervals around the clock ("… every 6 min, day and night – is that intended?").
- The first deadline is *lock start + interval*. A check-in in time runs *on every check-in in time* and starts the next
  interval. A check-in outside **every** check-in zone runs *checking in outside every check-in zone* once.
- No check-in until *deadline + grace* → *when a check-in is missed*; every further missed interval is penalised again
  (at most 10 at once). Each consequence can be scheduled *every time / every n-th / only the n-th time*.
- **Shortest interval:** 15 min. Optional **warning** N minutes before a deadline (with [notifications](./notifications)).
- **Blocking unlocking** (off by default, per rule): *"While a check-in is overdue, the wearer can't unlock"* – also
  when the lock's time has run out. Without it an overdue check-in only shows the "!" on the lock page.

### 📡 Stay inside – checked automatically

A required zone can have **windows** (e.g. 22:00–06:00, optionally only on certain weekdays; a window may cross midnight and
belongs to the day it starts). Background tracking checks them on **every location** – no tapping. During a window every
location **outside** all required zones whose window is active applies *when outside during a window* (at most once per
*at most once every*). Being in *any* of those zones is enough – e.g. "Home or Partner's place 22:00–06:00".

- Switched on with 📡 (off by default). Needs [background tracking](./background-tracking): adding the first window
  switches it on.
- **Time to arrive** (optional, globally or per zone): the check only starts N minutes after the window starts.
- **Reminder** (optional, globally or per zone): a push N minutes before a window starts – not when the wearer is already
  inside.
- **Inside long enough** (optional, globally or per zone): *inside for* N minutes in a row during a window (default 30;
  0 = on arrival) → *when inside that long* – e.g. **unfreeze** or remove time: "freeze the lock, it unfreezes after an hour
  at the gym". Counted from arriving (or the window start, if already there); leaving starts it again. Once per window
  and zone; a zone can set its own time and add extra consequences. It is checked every minute, so no new location is
  needed.
- Set *When the signal is missing* (📡 Tracking) – otherwise switching off the phone costs nothing; the settings check
  points this out.

## Forbidden zones

With background tracking, a stay in a forbidden zone follows a **timeline** (defaults, adjustable per zone):

```
0 min   you enter the zone
2 min   ⚠ warning: "leave within 8 min or: +1 h"
10 min  ❌ 1st penalty
11 min  ⚠ warning: "next penalty in 4 min"
15 min  ❌ 2nd penalty   … then every 5 min, with a warning 1 min after each penalty
```

- Warnings can be switched off; they need [notifications](./notifications) and are also written to the lock history.
- You only count as having left once you're **clearly** outside (accuracy included). Leaving and coming back within 5 min
  continues the timeline instead of starting at 0.
- A visit only noticed afterwards (e.g. delayed locations) gets the penalties of the time you were provably inside.
- Each penalty applies the rule's list plus the zone's **extra punishment**. Every consequence can be scheduled: *every time*,
  *every n-th time* (e.g. pillory at the 3rd, 6th … penalty) or *only the n-th time* (e.g. freeze at the 4th).
- **Time windows**: a zone can be forbidden only at certain times (e.g. *Bar* 20:00–02:00). If you are already inside when the
  window starts, the timeline starts at the window start.
- **Frozen only while there:** add ❄️ *Freeze* to the penalty and tick **Until leaving the zone**. The lock is frozen at the
  first penalty and unfrozen right when the wearer leaves – or when the forbidden time ends while they are still there.
  Outside the forbidden time the zone is a normal place – nothing is frozen.
- **Forbidden zones always need background tracking** – only it notices entering a zone. Marking a zone as forbidden
  switches tracking on.

## Reward zones

Being in a reward zone runs the reward (rule list + the zone's extra reward). Per zone you can set the **cooldown**, an own
**"at most N per hour / day / week / lock"** and a **minimum stay** (with background tracking, e.g. 45 min at the gym). The
rule's *at most* is an overall cap across all reward zones (default 1 per day; lock timezone).

## Travel

Lockation tells **🚶 on foot** (walking, running) from **🚗 vehicle** (bike, e-scooter, bus, tram, car, train, …) and
counts only real movement. It uses **background tracking** (OwnTracks) – switching on travel switches it on; manual
check-ins do not count.

**What counts**

- Locations worse than **±50 m** are ignored.
- A location counts once it is at least **50 m** from the last counted point – more with poor accuracy (both accuracy
  circles doubled). Standing still with GPS wobble adds nothing.
- After **15 min** without a location the stretch is not counted (it could have been a bus).
- **Faster than 15 km/h** = vehicle (bikes too; very fast runners may be detected as a vehicle). The phone's own GPS
  speed is used when OwnTracks sends it. A vehicle is confirmed after two fast locations in a row (200 m) – a single GPS
  jump never is.
- Stops in a vehicle (bus stop, traffic jam, a train in a station) still count as vehicle; after **3 min** slow the
  wearer is on foot again. Both values can be changed under *Advanced*.

**Rules per mode** (any combination)

| Rule | Meaning |
|---|---|
| **Goals** | Every *X* km in this mode the consequences run once (time consequences multiplied by the goals reached at once); leftover distance carries over. Optional cap: at most *X* km per hour / day / week / lock count. |
| **Required distance** | At least *X* km in this mode **per hour / day / week** (by the calendar – the first, partial one is not checked) or **per lock** (then unlocking is blocked until it is done). Missed → the consequences, optionally per missing km (1.3 km missing → 2×). |
| **Forbidden** (vehicle) | Travelling by vehicle is punished: optionally a warning first (the wearer can get off), then the penalty and repeats every *N* minutes while it lasts. Optional allowed times (e.g. the commute) and an allowance of *X* km per hour / day / week / lock. The keyholder is notified. |

The lock page shows the current mode, the kilometres per mode, the progress of the required distance and an active
vehicle warning. The history notes "🚗 Vehicle detected" and "🚶 On foot again".

## Scavenger hunt

- **Random route**: the checkpoints are only *possible* checkpoints. When the hunt starts, Lockation draws between *at least*
  and *at most* of them (e.g. 2–4) in random order. Nobody knows the route in advance – not even the author of a self-lock.
  Only drawn checkpoints are shown, synced to OwnTracks and counted.
- **Order**: *in order* (default) – only the current checkpoint counts; or *any order* – every unfound checkpoint counts and the
  hunt is completed when all are found.
- Being inside a checkpoint at any check-in or background update completes it (*each checkpoint*). After the last one the hunt
  is **completed** (*hunt completed*).
- **Reveal**:
  - *Hint + pin all on the map* (default) – all checkpoints are shown with their hints and status (found / current / upcoming).
    There are **no wrong guesses** in this mode.
  - *Hint + pin current on the map* – only the current checkpoint (any order: all open ones).
  - *Hint + hot/cold distance* – after a guess you see a band (< 200 m … > 5 km).
  - *Hint only*.
- **Hunt guess** (*Submit hunt guess here*, not in "pin all" mode): a guess at the wrong place is a **wrong turn**
  (*wrong turn* consequences, at most once per cooldown).
- With background tracking, the checkpoints you can see are synced to OwnTracks, so reaching one is reported immediately.
- Optional **time limit** (hunt fails, *time limit* runs once) and **block unlocking** until completed.
- **Start**: automatically with the lock (default), by the **wearer** (*Start hunt* button), by the **keyholder**, or at a
  **scheduled time** (date/time or minutes after the lock start). Before the start, checkpoints are hidden and don't count.
  The keyholder can always start the hunt early (*Start now*).
- **Pause / resume**: *nobody*, *keyholder only* (default) or *wearer and keyholder*. While paused the time limit stops and
  checkpoints don't count; the paused time is added to the time limit.
- **Ending early**: the keyholder can always end the hunt – without consequences. If allowed, the wearer can **give up** – the
  hunt counts as failed and *wearer gives up* runs (e.g. add 1 day). Unlocking is no longer blocked by the hunt afterwards.
- The other side is notified when someone starts, pauses, resumes or ends the hunt.

## Surprise missions

"🎯 Be at the café by 14:30!" – the wearer has to reach a zone in time.

- **Targets:** the zones you tick in the 🎯 **Missions** tab (default: all). **Forbidden zones are never mission targets.**
  Random missions skip the zone the wearer is in and zones closer than the *minimum distance*.
- **Random missions:** on average every *n* minutes (±50 %, so nobody can predict them), only between the *from / until* times
  (lock time zone). They work on self-locks too.
- **Sent by the keyholder:** pick a zone and the minutes on the main page; the keyholder can also cancel a running mission.
- **Arrival** counts by check-in or background location inside the zone before the deadline → *arrived in time*.
  Otherwise *too late* applies (with background tracking, a location taken in time still counts if it arrives up to 5 minutes later).
- **Safety:** the wearer can decline a mission ("can't right now") without penalty – by default once per day (any
  number per hour / day / week / lock, 0 = never). The keyholder is told.
- **How many missions** (optional): two rows – **at least [N] per [unit]** and **at most [N] per [unit]** accomplished
  missions, each with its own unit (hour, day, week – Monday–Sunday –, lock; by the calendar in the lock timezone).
  - A period that ends below the minimum costs the penalty you set **per missing mission** (the lock's first, partial
    period doesn't count).
  - "At least … per lock" **blocks unlocking** until it is reached.
  - Once the maximum is reached, no more random missions come in that period (the keyholder can still send one, dares
    still happen).
  - While the minimum is not reached, the wearer can tap **🎯 Give me a mission** (can be switched off).
  - The mission card shows the progress, e.g. "today: 1 (at least 2) · this week: 3 (at most 10)".
- The wearer gets a push notification for each mission and a reminder shortly before the end.

## Surprise zones

Mark a zone as **🎁 Surprise** in the Zones tab. The wearer sees it on the map – but not what happens inside.

- **Possible outcomes** (🎁 Surprise tab, up to 10 per zone): each has a text shown when it happens ("Treasure!",
  "Trap – stay 20 minutes"), a **weight** (higher = more likely) and consequences *when entering*. On entering, one outcome
  is drawn – it can reward or punish.
- **Hold the wearer inside** (optional per outcome):
  - *Stay inside for a while* – released after the set time, *when released* applies;
  - *Until the keyholder releases* – e.g. after a task or a verification picture; at the latest after the set time
    (so nobody gets stuck, e.g. on self-locks). The keyholder releases with **🔓 Release now** on the main page.
  - Leaving before being released applies *leaving before being released*. Leaving is noticed by the next location
    (background update or check-in).
- **Visits**: *only the first visit counts*, or *every visit draws again* (at most every n minutes).
- **On the map**: 🎁 not visited yet · 🎁✓ dashed: visited, can surprise again · ✓ grey: used up · ⏳ highlighted: holding
  the wearer right now.
- Optional: *show the wearer the possible outcomes* (not which one comes). Change notices during a lock only say
  "… surprise changed" – the contents stay a surprise.

## Zone actions (enter / leave)

Every zone – whatever its role, neutral too – can run consequences **when entering** and/or **when leaving** it
(Zones tab → zone → *⚡ Actions on enter / leave*):

- *Leaving counts only after at least … minutes inside* – e.g. **Gym**: leaving after at least 45 min → **unfreeze**.
- *Cooldown* – minimum time between two runs of the same action.
- With background tracking the actions run as soon as the wearer is inside / clearly outside (accuracy taken into account);
  with manual check-ins only at the next check-in inside / outside.
- The stay is counted from the first to the last location inside, so for "leaving after 45 min" keep tracking running.

## Background tracking

See [Background tracking](./background-tracking): background locations are evaluated for forbidden zones, stay-inside
windows, rewards, hunts, travel and more; a missing signal is penalised (optionally not during quiet hours, with a warning
before). The Tracking tab has two modes: **manual check-ins** or **manual check-ins + background tracking** – the
wearer can always tap *Check in* too. Manual check-in deadlines are only met by tapping.

## Changes during a lock

If the keyholder changes the rules while the lock is running, the changes apply immediately. Lockation writes a summary to the
lock history ("Zone *Casino* added; *Home* check-in interval 4 h → 2 h"), notifies the wearer, and shows a **Rules changed**
note on the check-in page until the wearer confirms it. Hidden hunt checkpoints are never revealed ("hunt checkpoints changed").
