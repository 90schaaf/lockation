/**
 * Required zones in plain words – one sentence per zone, an overview, and the settings check (hints that don't block
 * saving). Used by the settings page and the wearer's rule summary, so both say exactly the same.
 */
import { type ConfigIssue, type LockationConfig, manualCheckinsOn, stayWindowsOf, type Zone, zonesWithRole } from './config.js';
import { type Consequence, describeConsequence } from './consequences.js';
import { globalCheckinZones, orNames, requiredSlots } from './state.js';
import { fmtMinutes } from './view.js';
import { formatWindow } from './time.js';

const hoursText = (hours: { start: string; end: string; days?: readonly string[] }[]) => (hours.length ? hours.map(formatWindow).join(', ') : 'around the clock');

/** "every 4 h (08:00–22:00)" / "every 4 h, around the clock". */
function everyText(interval: number, hours: { start: string; end: string; days?: readonly string[] }[]) {
  return hours.length ? `every ${fmtMinutes(interval)} (${hoursText(hours)})` : `every ${fmtMinutes(interval)}, around the clock`;
}

/** One line per part of a required zone: what the wearer has to do there (only the parts that are switched on). */
export function requiredZoneSummary(config: LockationConfig, z: Zone): string[] {
  const r = config.rules.required;
  const q = z.required;
  const out: string[] = [];
  if (manualCheckinsOn(config)) {
    if (q.manual === 'global') {
      const others = globalCheckinZones(config).filter((x) => x.id !== z.id).map((x) => x.name);
      out.push(`✋ Tap "Check in" here${others.length ? ` or at ${orNames(others)}` : ''} at least ${everyText(r.intervalMinutes, r.hours)}${r.blockUnlock ? ' – blocks unlocking while overdue' : ''}.`);
    } else if (q.manual === 'own') {
      const hours = q.hours ?? r.hours;
      const block = q.blockUnlock ?? r.blockUnlock;
      out.push(`✋ Tap "Check in" here at least ${everyText(q.intervalMinutes ?? r.intervalMinutes, hours)} (own rule)${block ? ' – blocks unlocking while overdue' : ''}.`);
    } else out.push('✋ No manual check-ins here.');
  }
  const windows = stayWindowsOf(config, z);
  if (windows.length) {
    const arrive = q.arriveWithinMinutes ?? r.arriveWithinMinutes ?? 0;
    out.push(`📡 Stay inside ${windows.map(formatWindow).join(', ')}${arrive ? ` (arrive within ${fmtMinutes(arrive)})` : ''} – checked automatically, no tapping.`);
    if (r.onInsideDuringWindow.length || q.onInsideDuringWindow.length) {
      const n = q.insideMinutes ?? r.insideMinutes;
      out.push(`🏁 ${n ? `${fmtMinutes(n)} inside in a row` : 'Arriving'} during a window: ${[...r.onInsideDuringWindow, ...q.onInsideDuringWindow].map(describeConsequence).join(', ')} (once per window).`);
    }
  }
  if (!out.length) out.push('Nothing is required here yet.');
  return out;
}

/** "2 check-in deadlines: Home or Work every 4 h · Gym every 24 h. 1 automatic rule: CSS (stay inside)." */
export function requiredOverview(config: LockationConfig): string {
  const r = config.rules.required;
  if (!r.enabled || (!r.manual && !r.stay)) return 'Nothing is required yet – switch on ✋ manual check-ins or 📡 stay inside.';
  const slots = requiredSlots(config);
  const stay = zonesWithRole(config, 'required').filter((z) => stayWindowsOf(config, z).length);
  const parts: string[] = [];
  if (r.manual) {
    parts.push(
      slots.length
        ? `${slots.length} check-in deadline${slots.length === 1 ? '' : 's'}: ${slots.map((s) => `${s.name} ${s.hours.length ? `every ${fmtMinutes(s.intervalMinutes)} (${hoursText(s.hours)})` : `every ${fmtMinutes(s.intervalMinutes)}`}`).join(' · ')}.`
        : 'No check-in deadline yet.',
    );
  }
  if (r.stay) parts.push(stay.length ? `${stay.length} automatic rule${stay.length === 1 ? '' : 's'}: ${stay.map((z) => `${z.name} (stay inside)`).join(', ')}.` : 'No stay-inside window yet.');
  return parts.join(' ');
}

/** Settings check: likely mistakes that don't block saving. */
export function configWarnings(config: LockationConfig): ConfigIssue[] {
  const out: ConfigIssue[] = [];
  const r = config.rules.required;
  const warn = (path: string, message: string) => out.push({ path, message });
  if (r.enabled) {
    for (const s of requiredSlots(config)) {
      if (s.intervalMinutes < 60 && !s.hours.length) {
        warn(s.key === '*' ? 'rules.required.intervalMinutes' : `zones.${config.zones.findIndex((z) => z.id === s.key)}.required.intervalMinutes`, `${s.name} needs a check-in every ${fmtMinutes(s.intervalMinutes)}, day and night – is that intended? Set active hours to limit it.`);
      }
    }
    if (manualCheckinsOn(config) && !requiredSlots(config).length) warn('rules.required.manual', 'Manual check-ins are on, but every zone is set to "no manual check-ins" – nothing is checked.');
    if (r.stay && !zonesWithRole(config, 'required').some((z) => z.required.stayWindows.length)) warn('rules.required.stay', 'Stay inside is on, but no zone has a window yet.');
    zonesWithRole(config, 'required').forEach((z) => {
      const i = config.zones.indexOf(z);
      if (stayWindowsOf(config, z).length && !r.onOutsideDuringWindow.length && !z.required.onOutsideDuringWindow.length) {
        warn(`zones.${i}.required.onOutsideDuringWindow`, `Being outside "${z.name}" during its stay-inside window has no consequence.`);
      }
    });
  }
  const automatic = zonesWithRole(config, 'required').some((z) => stayWindowsOf(config, z).length) || (config.rules.forbidden.enabled && zonesWithRole(config, 'forbidden').length > 0);
  if (config.tracking.enabled && automatic && !config.tracking.onHeartbeatMissed.length) {
    warn('tracking.onHeartbeatMissed', 'Switching off the phone costs nothing right now – stay-inside windows and forbidden zones only work while locations arrive. Set "When the signal is missing".');
  }
  return out;
}

/** Wearer's rule summary lines for required zones. */
export function requiredRuleLines(config: LockationConfig): string[] {
  const r = config.rules.required;
  const lines: string[] = [];
  for (const z of zonesWithRole(config, 'required')) for (const l of requiredZoneSummary(config, z)) lines.push(`${z.name}: ${l}`);
  const list = (cs: Consequence[]) => (cs.length ? cs.map(describeConsequence).join(', ') : 'nothing');
  const slots = requiredSlots(config);
  for (const s of slots) {
    lines.push(`Check-in at ${s.name} missed (grace ${fmtMinutes(s.graceMinutes)}): ${list(s.onMissed)}.`);
    if (s.onSuccess.length) lines.push(`Check-in at ${s.name}: ${list(s.onSuccess)}.`);
  }
  if (slots.length && r.onOutside.length) lines.push(`Checked in somewhere else: ${list(r.onOutside)}.`);
  if (zonesWithRole(config, 'required').some((z) => stayWindowsOf(config, z).length)) {
    lines.push(`Outside during a stay-inside window: ${list(r.onOutsideDuringWindow)} (at most every ${fmtMinutes(r.windowCooldownMinutes)}).`);
  }
  if (slots.some((s) => s.warnBeforeMinutes)) lines.push('You get a warning before a check-in is due (if notifications are set up).');
  return lines;
}
