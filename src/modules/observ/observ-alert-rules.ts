import type { Artifacts, CheckResult, GateCheck, GateContext, Module } from '../../types.js';

/**
 * observ-alert-rules — threshold alert evaluation over the recorded gate/diff
 * evidence. Six built-in rules compare observed values (gate failures, gate
 * warnings, diff divergence ratio, diff errors, case error ratio, gate wall
 * clock) against thresholds; firing rules map to severity levels
 * (critical/warn/info) and drive the check status. Rules can be silenced via
 * raw.alertSilence — a boolean mutes everything, an object maps rule ids to
 * ISO until-timestamps.
 */

type Severity = 'critical' | 'warn' | 'info';

interface Rule {
  id: string;
  severity: Severity;
  threshold: number;
  value: (a: Artifacts) => number | null;
  compare: (v: number, t: number) => boolean;
  text: (v: number) => string;
}

function ratio(n: number, d: number): number | null {
  return d > 0 ? n / d : null;
}

const RULES: readonly Rule[] = [
  {
    id: 'gate-failures', severity: 'critical', threshold: 0,
    value: (a) => (a.gate && Array.isArray(a.gate.checks) ? a.gate.checks.filter((c) => c.status === 'fail').length : null),
    compare: (v, t) => v > t,
    text: (v) => `${v} failing gate checks`,
  },
  {
    id: 'gate-warnings', severity: 'warn', threshold: 3,
    value: (a) => (a.gate && Array.isArray(a.gate.checks) ? a.gate.checks.filter((c) => c.status === 'warn').length : null),
    compare: (v, t) => v > t,
    text: (v) => `${v} gate checks in warn state`,
  },
  {
    id: 'diff-divergence', severity: 'critical', threshold: 0.05,
    value: (a) => (a.diff ? ratio(a.diff.divergent, a.diff.total) : null),
    compare: (v, t) => v > t,
    text: (v) => `${(v * 100).toFixed(1)}% of cases divergent`,
  },
  {
    id: 'diff-errors', severity: 'warn', threshold: 0,
    value: (a) => (a.diff && typeof a.diff.errors === 'number' ? a.diff.errors : null),
    compare: (v, t) => v > t,
    text: (v) => `${v} diff cases ended in error`,
  },
  {
    id: 'case-error-ratio', severity: 'warn', threshold: 0.1,
    value: (a) => (a.cases ? ratio(a.cases.filter((c) => c.error !== undefined).length, a.cases.length) : null),
    compare: (v, t) => v > t,
    text: (v) => `${(v * 100).toFixed(1)}% of recorded cases threw`,
  },
  {
    id: 'gate-slow', severity: 'info', threshold: 60000,
    value: (a) => (a.gate && typeof a.gate.durationMs === 'number' ? a.gate.durationMs : null),
    compare: (v, t) => v > t,
    text: (v) => `gate took ${(v / 1000).toFixed(1)}s`,
  },
];

/** Resolves the silence window for a rule from raw.alertSilence, or null. */
function silenceFor(rawSilence: unknown, rule: string): string | null {
  if (rawSilence === true) return 'all rules muted (raw.alertSilence: true)';
  if (rawSilence === null || typeof rawSilence !== 'object' || Array.isArray(rawSilence)) return null;
  const map = rawSilence as Record<string, unknown>;
  const v = map[rule];
  if (v === undefined) return null;
  if (v === true) return `silenced by config (raw.alertSilence.${rule}: true)`;
  if (typeof v === 'string') {
    const until = Date.parse(v);
    if (!Number.isNaN(until)) {
      return until > Date.now() ? `silenced until ${v}` : `silence window ${v} already expired`;
    }
  }
  return null;
}

const m: Module = {
  id: 'observ-alert-rules',
  name: 'Alert Rules',
  category: 'observ',
  description: 'Evaluates threshold alert rules (gate failures and warnings, diff divergence and errors, case error ratio, slow gate) against recorded evidence with critical/warn/info severity mapping and configurable silence windows.',
  keywords: ['alerts', 'thresholds', 'rules', 'severity', 'silence', 'observability'],
  features: [
    { id: 'observ-alert-rules:rule-set', name: 'Rule set', description: 'Six built-in rules with fixed thresholds: gate-failures (>0, critical), gate-warnings (>3), diff-divergence (>5%, critical), diff-errors (>0), case-error-ratio (>10%), gate-slow (>60s, info).', kind: 'policy' },
    { id: 'observ-alert-rules:artifact-eval', name: 'Artifact eval', description: 'Rules read observed values live from the gate context artifacts (gate report, diff report, recorded cases); rules whose evidence is missing are reported as not-evaluable instead of guessing.', kind: 'check' },
    { id: 'observ-alert-rules:severity-levels', name: 'Severity levels', description: 'Firing critical rules fail the check (severity error), firing warn rules mark it warn, info-level rules land in details only — the exact severity mapping an Alermanager-style receiver expects.', kind: 'policy' },
    { id: 'observ-alert-rules:silence-window', name: 'Silence window', description: 'raw.alertSilence true mutes every rule; an object maps rule ids to ISO until-timestamps (or true) — silenced rules keep their firing state visible in details but never drive the status.', kind: 'policy' },
  ],
  register(ctx) {
    const check: GateCheck = {
      id: 'observ-alert-rules:eval',
      name: 'Threshold alert evaluation',
      severity: 'warn',
      description: 'Evaluates the built-in alert rules over gate/diff/case evidence with severity mapping and silence windows.',
      run(gctx: GateContext): CheckResult {
        const id = 'observ-alert-rules:eval';
        try {
          const details: string[] = [];
          let criticalFiring = 0, warnFiring = 0, infoFiring = 0;
          let silenced = 0, notEvaluable = 0;
          const rawSilence = gctx.config.raw['alertSilence'];
          for (const rule of RULES) {
            const value = rule.value(gctx.artifacts);
            const hush = silenceFor(rawSilence, rule.id);
            if (value === null) {
              notEvaluable++;
              details.push(`[${rule.severity}] ${rule.id}: no evidence — not evaluable`);
              continue;
            }
            const firing = rule.compare(value, rule.threshold);
            const label = firing ? (hush ? 'FIRING (silenced)' : 'FIRING') : 'ok';
            details.push(`[${rule.severity}] ${rule.id}: ${rule.text(value)} vs threshold ${rule.threshold} — ${label}${hush ? ` — ${hush}` : ''}`);
            if (firing && hush) silenced++;
            else if (firing && rule.severity === 'critical') criticalFiring++;
            else if (firing && rule.severity === 'warn') warnFiring++;
            else if (firing) infoFiring++;
          }
          if (criticalFiring > 0) {
            return { check: id, status: 'fail', severity: 'error', summary: `${criticalFiring} critical alert rule(s) firing`, details };
          }
          if (warnFiring > 0) {
            return { check: id, status: 'warn', severity: 'warn', summary: `${warnFiring} warn alert rule(s) firing`, details };
          }
          const note = silenced > 0 ? `, ${silenced} firing but silenced` : '';
          return {
            check: id,
            status: 'pass',
            severity: 'warn',
            summary: `${RULES.length} rules evaluated: no unsilenced firing rules${note}${notEvaluable ? ` (${notEvaluable} without evidence)` : ''}${infoFiring ? `, ${infoFiring} info-level` : ''}`,
            details,
          };
        } catch (err) {
          return { check: id, status: 'fail', severity: 'warn', summary: `internal error: ${err instanceof Error ? err.message : String(err)}`, details: [] };
        }
      },
    };
    ctx.registerCheck(check);
  },
};

export default m;
