# Random scenarios

A lock can have up to **30 scenarios** – for example "🏋️ Gym day", "🏠 House arrest" or "🧭 Hunt day". Lockation draws one,
it applies for a while, then the next one follows. Nobody knows in advance what comes next.

**A scenario is simply a settings file.** You set it up like a normal lock and export it – nothing new to learn.

## 1. Build the scenarios

For each scenario:

1. Open the **[scenario builder](/app/config.html?builder)** – the settings page outside a lock.
2. Give the scenario a **name** and, optionally, a **description** (shown to the wearer when it starts).
3. Set it up like a normal lock: zones (required, forbidden, reward, surprise), travel, hunt, missions, toys …
4. **⬇ Export scenario** – the file is your scenario (name and description included). **🆕 Start new scenario** clears
   the builder for the next one.

A settings file exported from any lock (💾 tab) works as a scenario, too – it is then named after the file.

Everything in the file applies while its scenario is active – except **timezone and privacy**, which always come from
the lock.

## 2. Add them to the lock

Settings page of the lock, tab **🎲 Scenarios** → enable, then **⬆ Import settings files or a pack…** – several files at
once. Each file becomes one scenario with the name and description from the builder (otherwise named after the file);
a short preview shows what is in it
("2 zones: ⏱ Home · ⛔ Bar · 🚶 travel").

Per scenario:

- **name, icon, description** (shown to the wearer), **weight** (higher = more likely), optional **timer**;
- whether the wearer **sees its rules**, or 🕵️ **mystery** – only name and description, the zones without their roles;
- consequences **when it starts / ends** and **when the wearer gives it up** (instead of "when it ends");
- **⬇ Download** the file, edit it in the normal setup, **⟳ Replace file** – name, weight and the rest stay.

**⬇ Export all as a pack** saves all scenarios in one file (`lockation-scenarios.json`) – import it into the next lock in
one go. The demo has an **example pack**.

## 3. When a scenario is drawn

Any combination of: **at the start** · **on a schedule** (every day at a time, or every *N* hours) · **at random times** ·
**by the keyholder** (draw / pick / end on the lock page) · **by the wearer** (while none is active). Weighted, never the
same twice in a row.

- A scenario lasts until the next draw or until its **timer** runs out (then the next one, or back to the normal setup).
- **Giving up:** on self-locks the wearer can always give up the active scenario (🏳 on the lock page); on other locks
  only if the keyholder allows it. That scenario's "when given up" consequences apply, whatever still runs (hunt,
  mission) ends, and it continues like after a timer. The keyholder is notified.
- The **normal setup** of the lock (the other tabs) applies while no scenario is active – or nothing, if you switch it
  off.
- On a switch the rules **start fresh** (deadlines, hunt, missions, surprise zones, travel periods). While a hunt, a
  mission or a surprise hold runs, the switch waits (a scheduled draw is skipped) – or ends it, optionally with
  consequences.

## 4. The wearer confirms the places

Before the first scenario, the wearer sees **all places of all scenarios** on a map – names and positions, **not what
they do** – and confirms *"I know these places and can reach them"*. Until then no scenario is drawn. If a file is
replaced with new places, its scenario can only be drawn once the wearer has confirmed them too. On self-locks this step
is skipped.

**Background tracking:** if a scenario uses background tracking, the wearer sets up OwnTracks (📡 card) and sends a
first location – by default **no scenario at all starts before that** (on self-locks, too), so the phone is always
ready. The keyholder can relax this in the 🎲 Scenarios tab: then the scenarios without tracking run meanwhile. Until then, and whenever the
rules that apply have no tracking, Lockation keeps tracking on **without penalties**, so the phone keeps reporting and a
missing signal costs nothing there.

## Storage

The scenarios are stored on the Lockation server (30 files are too large for the Chaster configuration). A running lock
has its own copy – changing a shared-lock template never changes running locks.
