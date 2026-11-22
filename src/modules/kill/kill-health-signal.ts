import { promises as fsp } from 'node:fs';
import path from 'node:path';
import type { CaseDiff, DiffReport, Module, ReporterSection } from '../../types.js';

/**
 * kill-health-signal — report section exposing per-unit health computed from
 * the live kill system: switch state (.ta/kill-switches.json), breaker state
 * (.ta/kill-breaker.json), and probe outcomes (the diff artifact). A unit is
 * healthy, degraded (half-open breaker or divergence), or killed. The same
 * signal is exposed machine-readably as .ta/kill-health.json with a
 * schemaVersion so consumers can detect format changes.
 */

const HEALTH_SCHEMA_VERSION = 1;

type Health = 'healthy' | 'degraded' | 'killed';

interface UnitHealth {
  unit: string;
  switchState: string;
  breakerState: string;
  probeTotal: number;
  probeOk: number;
  health: Health;
  note: string;
}

async function readJsonQuiet<T>(file: string): Promise<T | null> {
  try {
    return JSON.parse(await fsp.readFile(file, 'utf8')) as T;
  } catch {
    return null;
  }
}

function probeStats(diff: DiffReport | undefined): Map<string, { total: number; ok: number }> {
  const map = new Map<string, { total: number; ok: number }>();
  if (!diff || !Array.isArray(diff.cases)) return map;
  for (const c of diff.cases as CaseDiff[]) {
    if (typeof c.unit !== 'string') continue;
    const cur = map.get(c.unit) ?? { total: 0, ok: 0 };
    cur.total++;
    if (c.status === 'equal') cur.ok++;
    map.set(c.unit, cur);
  }
  return map;
}

function classify(switchState: string, breakerState: string, probeOk: number, probeTotal: number): { health: Health; note: string } {
  if (switchState === 'killed' || breakerState === 'open') {
    return { health: 'killed', note: switchState === 'killed' ? 'switch killed — original serving' : 'breaker open — original serving' };
  }
  if (breakerState === 'half-open') return { health: 'degraded', note: 'breaker half-open — probes in flight' };
  if (probeTotal > 0 && probeOk < probeTotal) return { health: 'degraded', note: `${probeTotal - probeOk} divergent probe case(s)` };
  return { health: 'healthy', note: probeTotal > 0 ? `${probeOk}/${probeTotal} probes equal` : 'no probe evidence yet' };
}

const healthSection: ReporterSection = {
  id: 'kill-health-signal',
  title: 'Kill health signal',
  order: 1530,
  description: 'Per-unit health (healthy / degraded / killed) from switch state, breaker state, and diff probe outcomes; also exported as versioned .ta/kill-health.json.',
  render: async (rctx): Promise<string> => {
    try {
      const dir = rctx.config.artifactsDir;
      const registry = await readJsonQuiet<{ units?: Record<string, { state?: string }> }>(path.join(dir, 'kill-switches.json'));
      const breakers = await readJsonQuiet<{ units?: Record<string, { state?: string }> }>(path.join(dir, 'kill-breaker.json'));
      const probes = probeStats(rctx.artifacts.diff);

      const switches = registry?.units ?? {};
      const breakerUnits = breakers?.units ?? {};
      const units = [...new Set([...Object.keys(switches), ...Object.keys(breakerUnits), ...probes.keys()])].sort();

      const rows: UnitHealth[] = units.map((unit) => {
        const switchState = String(switches[unit]?.state ?? 'active');
        const breakerState = String(breakerUnits[unit]?.state ?? 'closed');
        const p = probes.get(unit) ?? { total: 0, ok: 0 };
        const { health, note } = classify(switchState, breakerState, p.ok, p.total);
        return { unit, switchState, breakerState, probeTotal: p.total, probeOk: p.ok, health, note };
      });

      const counts = { healthy: 0, degraded: 0, killed: 0 };
      for (const r of rows) counts[r.health]++;

      const signal = { schemaVersion: HEALTH_SCHEMA_VERSION, computedAt: new Date().toISOString(), summary: counts, units: rows };
      try {
        const file = path.join(dir, 'kill-health.json');
        await fsp.mkdir(path.dirname(file), { recursive: true });
        await fsp.writeFile(file, JSON.stringify(signal, null, 2) + '\n', 'utf8');
      } catch (err) {
        rctx.log.warn(`kill-health-signal: could not write kill-health.json: ${err instanceof Error ? err.message : String(err)}`);
      }

      const lines: string[] = ['### Kill health signal', ''];
      lines.push(`- healthy **${counts.healthy}** / degraded **${counts.degraded}** / killed **${counts.killed}** (schemaVersion ${HEALTH_SCHEMA_VERSION}, machine copy in .ta/kill-health.json)`);
      lines.push('');
      lines.push('| unit | switch | breaker | probes equal | health | note |');
      lines.push('| --- | --- | --- | --- | --- | --- |');
      for (const r of rows.slice(0, 20)) {
        lines.push(`| ${r.unit} | ${r.switchState} | ${r.breakerState} | ${r.probeTotal > 0 ? `${r.probeOk}/${r.probeTotal}` : '—'} | ${r.health} | ${r.note} |`);
      }
      if (rows.length === 0) lines.push('| (no units under kill control — no switches, breakers, or probe evidence yet) | — | — | — | — | — |');
      if (rows.length > 20) lines.push(`| … ${rows.length - 20} more units (see .ta/kill-health.json) | | | | | |`);
      lines.push('');
      lines.push('_Source: .ta/kill-switches.json + .ta/kill-breaker.json + the diff artifact; health = killed (switch/breaker) > degraded (half-open or divergence) > healthy._');
      return lines.join('\n');
    } catch (err) {
      return `_Kill health signal section failed: ${err instanceof Error ? err.message : String(err)}_`;
    }
  },
};

const m: Module = {
  id: 'kill-health-signal',
  name: 'Health Signal',
  category: 'kill',
  description: 'Report section exposing per-unit health (healthy / degraded / killed) computed from switch state, breaker state, and diff probe outcomes, exported both as markdown and as a versioned .ta/kill-health.json signal.',
  keywords: ['health', 'signal', 'state', 'degraded', 'probes', 'kill'],
  features: [
    { id: 'kill-health-signal:health-state', name: 'Health state', description: 'Merges switch state, breaker state, and probe evidence into one healthy/degraded/killed classification per unit, rendered as a report table.', kind: 'report' },
    { id: 'kill-health-signal:degraded-units', name: 'Degraded units', description: 'Units surface as degraded while their breaker is half-open or any probe case diverged — distinct from fully killed units, which show who is serving the original.', kind: 'detector' },
    { id: 'kill-health-signal:versioned-schema', name: 'Versioned schema', description: 'The signal is written to .ta/kill-health.json with an embedded schemaVersion (1) so machine consumers can detect breaking format changes.', kind: 'report' },
    { id: 'kill-health-signal:probe-summary', name: 'Probe summary', description: 'Per-unit probe bookkeeping (equal / total diff cases) rides along with each health row, making the evidence behind every state visible.', kind: 'report' },
  ],
  register(ctx) {
    try {
      ctx.registerReporter(healthSection);
    } catch (err) {
      ctx.log.warn(`kill-health-signal registration failed: ${String(err)}`);
    }
  },
};

export default m;
