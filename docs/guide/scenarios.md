# Random scenarios

A lock can have up to **30 scenarios** – complete rule sets such as "🏋️ Gym day", "🏠 House arrest" or "🧭 Hunt day".
Lockation draws one, it applies for a while, then the next one follows. Nobody knows in advance what comes next – this
makes self-locks exciting, too.

::: tip Status
Phase 1: scenarios, drawing, timers, mystery mode and switching. Success / failure, giving up, "unlock after X
scenarios", deck mode, reroll tokens and voting follow.
:::

## Set up (keyholder)

Settings page, tab **🎲 Scenarios**:

1. **Enable** random scenarios.
2. **Add scenarios** – empty, or as a copy of the base. Each has a name, an icon, an optional **description** (shown to
   the wearer), a **weight** (higher = more likely) and an optional **timer**.
3. **Edit rules** – the selector **"Editing: Base ▾ | …"** above the tabs switches all tabs to that scenario: its zones,
   required / forbidden / reward / surprise zones, travel, hunt, missions and zone actions. A settings file can be
   imported into a scenario on the 💾 tab while editing it.

**Shared by all scenarios:** privacy, notifications, tracking, toy control (incl. the emergency stop), anti-cheat and
the scenario settings. Turning on something in a scenario that needs a shared setting (e.g. travel → background
tracking) turns that setting on for all.

**Shared places** – a place such as *Home* can be used by several scenarios: on the 🗺 Zones (or 🧭 Hunt) tab, **🔗 Share**
turns a zone into a shared place, **🔗 Add a shared place…** adds one to the scenario you are editing. Name, position
and radius are then the same everywhere – moving it on the map moves it in every scenario – while its role (required,
forbidden, …) and settings stay per scenario. **Make it own** turns it back into a zone of this scenario only. The list
*🔗 Shared places* shows where each place is used; deleting one removes it from every scenario. Scenarios can of course
also have zones of their own.

**Base** – the lock's own zones and rules ("Base" in the selector) apply while no scenario is active (before the first
draw, after a timer). Switch it off to have nothing but the shared settings between scenarios.

## When a scenario is drawn

Any combination of:

- **at the lock start**;
- **on a schedule** – every day at a time, or every *N* hours;
- **at random times** – on average every *N* minutes (± 50 %);
- **by the keyholder** – "🎲 Draw", "Start this one" or "End" on the lock page;
- **by the wearer** – "🎲 Draw a scenario" while none is active (on self-locks this is how the wearer draws).

The draw is **weighted** and never repeats the same scenario twice in a row.

## Duration and switching

- A scenario lasts **until the next draw**, or until its **timer** runs out – then the next one is drawn, or the base
  applies again (setting).
- On a switch the rules **start fresh**: required check-in deadlines, the hunt, missions, surprise zones, travel periods
  and toy actions that keep running. The lock start, tracking, the toys and the counters stay.
- **While a hunt, a surprise mission or a surprise hold runs:** either no switch until it is done (a scheduled or random
  draw is then skipped, not caught up), or switch anyway and end it – optionally with consequences.
- **Editing the active scenario during a lock:** applies immediately (the wearer sees the "rules changed" summary), or
  the active scenario stays as it was when it started.
- Each scenario can have consequences **when it starts** and **when it ends**.

## What the wearer sees

- Always the **name**, the **description** and the **timer** (card 🎲 Scenario on the lock page), plus a push when a new
  one is drawn.
- The **rules** – unless "the wearer sees the rules" is switched off.
- **🕵️ Mystery** – only name and description: the rules are secret and the zones are shown **without their roles**, so the
  wearer knows *where* something can happen, not *what*. The keyholder always sees everything.

## Storage

The scenarios are stored on the Lockation server (30 rule sets are too large for the Chaster configuration). A running
lock has its own copy – editing a shared-lock template never changes locks that are already running.

## Demo

The demo has three example scenarios; Home and Gym are shared places, the juice bar exists only in "Gym day". Draw one on the lock page (🎲), switch to "View as keyholder" to pick one, or edit
them on the settings page.
