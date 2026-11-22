import { promises as fsp } from 'node:fs';
import path from 'node:path';
import type { Module, ReporterSection } from '../../types.js';

/**
 * kill-metrics-export — counters for kill-switch events. The report section
 * reads the audit trail in .ta/kill-switches.json and derives per-unit switch
 * counts, total transitions, and flap detection (several toggles of one unit
 * inside a sliding window). Metrics are exposed as markdown and as
 * .ta/kill-metrics.json; a killMetrics.resetBefore config timestamp zeroes
 * the counters for older entries without mutating the audit trail.
 */

interface AuditEntry { ts?: string; unit?: string; action?: string; }

interface NormalizedEntry { ts: string; unit: string; action: string; }

const FLAP_WINDOW_DEFAULT = 15 * 60 * 1000; // 15 minutes
const FLAP_MIN_TOGGLES = 3;

async function readAudit(file: string): Promise<NormalizedEntry[]> {
  try {
    const raw = JSON.parse(await fsp.readFile(file, 'utf8')) as { audit?: AuditEntry[] };
    if (!Array.isArray(raw.audit)) return [];
    const out: NormalizedEntry[] = [];
    for (const e of raw.audit) {
      if (typeof e.ts !== 'string') continue;
      out.push({ ts: e.ts, unit: typeof e.unit === 'string' ? e.unit : '?', action: typeof e.action === 'string' ? e.action : '?' });
    }
    return out;
  } catch {
    return [];
  }
}

function flapWindows(times: number[], windowMs: number): number {
  // sliding count: number of timestamps that sit in a window with >= FLAP_MIN_TOGGLES toggles
  let flapping = 0;
  for (let i = 0; i < times.length; i++) {
    let inWindow = 0;
    for (let j = i; j < times.length && times[j] - times[i] <= windowMs; j++) inWindow++;
    if (inWindow >= FLAP_MIN_TOGGLES) flapping++;
  }
  return flapping;
}

function fmtMs(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)}ms`;
  if (ms < 60_000) return `${Math.round(ms / 1000)}s`;
  if (ms < 3_600_000) return `${Math.round(ms / 60_000)}m`;
  return `${Math.round(ms / 3_600_000)}h`;
}

const metricsSection: ReporterSection = {
  id: 'kill-metrics-export',
  title: 'Kill metrics',
  order: 1540,
  description: 'Switch-event counters, flap detection over the audit trail, and the active reset point, exported to .ta/kill-metrics.json.',
  render: async (rctx): Promise<string> => {
    try {
      const file = path.join(rctx.config.artifactsDir, 'kill-switches.json');
      const audit = await readAudit(file);

      const raw = rctx.config.raw;
      const cfg = (typeof raw['killMetrics'] === 'object' && raw['killMetrics'] !== null ? raw['killMetrics'] : {}) as Record<string, unknown>;
      const windowMs = Number(cfg['flapWindowMs']);
      const window = Number.isFinite(windowMs) && windowMs > 0 ? windowMs : FLAP_WINDOW_DEFAULT;
      const resetBeforeRaw = typeof cfg['resetBefore'] === 'string' ? cfg['resetBefore'] : null;
      const resetBefore = resetBeforeRaw !== null ? Date.parse(resetBeforeRaw) : null;
      const effective = Number.isNaN(resetBefore as number) ? null : resetBefore;
      const considered = effective !== null ? audit.filter((e) => Date.parse(e.ts) >= (effective as number)) : audit;

      const perUnit = new Map<string, { toggles: number; times: number[]; last?: string }>();
      for (const e of considered) {
        if (e.unit === '*' || e.unit === '?') continue; // bulk entries roll into totals only
        const cur = perUnit.get(e.unit) ?? { toggles: 0, times: [] };
        cur.toggles++;
        cur.times.push(Date.parse(e.ts));
        cur.last = e.ts;
        perUnit.set(e.unit, cur);
      }
      const flapping = [...perUnit.entries()].filter(([, v]) => v.times.length >= FLAP_MIN_TOGGLES && flapWindows([...v.times].sort((a, b) => a - b), window) > 0);

      const metrics = {
        generatedAt: new Date().toISOString(),
        totalSwitchEvents: considered.length,
        perUnitSwitchCount: Object.fromEntries([...perUnit.entries()].map(([u, v]) => [u, v.toggles])),
        flappingUnits: flapping.map(([u]) => u),
        flapWindowMs: window,
        resetBefore: effective !== null ? new Date(effective).toISOString() : null,
      };
      try {
        const outFile = path.join(rctx.config.artifactsDir, 'kill-metrics.json');
        await fsp.mkdir(path.dirname(outFile), { recursive: true });
        await fsp.writeFile(outFile, JSON.stringify(metrics, null, 2) + '\n', 'utf8');
      } catch (err) {
        rctx.log.warn(`kill-metrics-export: could not write kill-metrics.json: ${err instanceof Error ? err.message : String(err)}`);
      }

      const lines: string[] = ['### Kill metrics', ''];
      lines.push(`- switch events: **${considered.length}** (${audit.length - considered.length} excluded by the reset point${effective !== null ? ` at ${new Date(effective).toISOString()}` : ''})`);
      lines.push(`- flap detect: ${flapping.length} unit(s) toggled >= ${FLAP_MIN_TOGGLES} times inside a ${fmtMs(window)} window`);
      lines.push('- exposure: this table plus machine-readable .ta/kill-metrics.json');
      lines.push('');
      lines.push('| unit | switches | last switch | flapping |');
      lines.push('| --- | --- | --- | --- |');
      const units = [...perUnit.entries()].sort((a, b) => b[1].toggles - a[1].toggles);
      for (const [unit, v] of units.slice(0, 15)) {
        const isFlap = flapping.some(([u]) => u === unit);
        lines.push(`| ${unit} | ${v.toggles} | ${v.last ?? '—'} | ${isFlap ? 'YES' : 'no'} |`);
      }
      if (units.length === 0) lines.push('| (no switch events after the reset point) | 0 | — | no |');
      if (units.length > 15) lines.push(`| … ${units.length - 15} more units (see .ta/kill-metrics.json) | | | |`);
      lines.push('');
      lines.push(`_Counter reset: set killMetrics.resetBefore to an ISO timestamp in the config to zero the counters from that moment; the audit trail itself is never mutated._`);
      return lines.join('\n');
    } catch (err) {
      return `_Kill metrics section failed: ${err instanceof Error ? err.message : String(err)}_`;
    }
  },
};

const m: Module = {
  id: 'kill-metrics-export',
  name: 'Kill Metrics',
  category: 'kill',
  description: 'Report section counting kill-switch events from the audit trail: per-unit switch counts, sliding-window flap detection, machine-readable exposure as .ta/kill-metrics.json, and a config-driven counter reset that never mutates the trail.',
  keywords: ['metrics', 'counters', 'flap', 'kill', 'expose', 'reset'],
  features: [
    { id: 'kill-metrics-export:switch-count', name: 'Switch count', description: 'Per-unit and total transition counts derived from the .ta/kill-switches.json audit trail, with each unit\'s last switch time.', kind: 'report' },
    { id: 'kill-metrics-export:flap-detect', name: 'Flap detect', description: 'Sliding-window detection flags any unit toggled 3+ times inside killMetrics.flapWindowMs (default 15m) as flapping, both in the table and in the JSON metrics.', kind: 'detector' },
    { id: 'kill-metrics-export:metrics-expose', name: 'Metrics expose', description: 'Counters, flapping units, window size, and reset point are written to .ta/kill-metrics.json and rendered as a markdown table — two exposure formats from one render.', kind: 'report' },
    { id: 'kill-metrics-export:counter-reset', name: 'Counter reset', description: 'Setting killMetrics.resetBefore to an ISO timestamp excludes all older audit entries from the counters (a logical reset) while the audit trail itself stays untouched.', kind: 'policy' },
  ],
  register(ctx) {
    try {
      ctx.registerReporter(metricsSection);
    } catch (err) {
      ctx.log.warn(`kill-metrics-export registration failed: ${String(err)}`);
    }
  },
};

export default m;
