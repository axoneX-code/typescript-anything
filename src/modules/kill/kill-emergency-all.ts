import { promises as fsp } from 'node:fs';
import path from 'node:path';
import type { CheckResult, GateCheck, GateContext, Module } from '../../types.js';

/**
 * kill-emergency-all — the TA_KILL_ALL=original|port global switch. When set
 * it overrides every other kill signal (TA_UNIT_* env flags, the config kill
 * section, and the switch registry) and fails the gate: a global kill means
 * nothing ships. Activations are audited to .ta/kill-emergency.json, the loud
 * warning fires only on the first sighting (warn-once) until
 * TA_KILL_ALL_ACK=1 acknowledges it, and the audit outlives the panic.
 */

interface Activation { seenAt: string; value: 'original' | 'port'; overridden: number; }

interface EmergencyFile {
  version: number;
  activations: Activation[];
  acknowledged: string | null;
}

const ACTIVATION_CAP = 100;

function emergencyPath(artifactsDir: string): string {
  return path.join(artifactsDir, 'kill-emergency.json');
}

async function readEmergency(file: string): Promise<EmergencyFile> {
  try {
    const raw = JSON.parse(await fsp.readFile(file, 'utf8')) as Partial<EmergencyFile>;
    const activations = Array.isArray(raw.activations)
      ? raw.activations.filter((a): a is Activation => a && typeof a.seenAt === 'string' && (a.value === 'original' || a.value === 'port'))
      : [];
    return { version: 1, activations, acknowledged: typeof raw.acknowledged === 'string' ? raw.acknowledged : null };
  } catch {
    return { version: 1, activations: [], acknowledged: null };
  }
}

async function writeEmergency(file: string, data: EmergencyFile): Promise<void> {
  await fsp.mkdir(path.dirname(file), { recursive: true });
  await fsp.writeFile(file, JSON.stringify(data, null, 2) + '\n', 'utf8');
}

function countOverriddenSignals(): { env: number; config: number; registry: number } {
  let envCount = 0;
  for (const name of Object.keys(process.env)) {
    if (name.startsWith('TA_UNIT_') && (process.env[name] === 'original' || process.env[name] === 'port')) envCount++;
  }
  let configCount = 0;
  let registryCount = 0;
  return { env: envCount, config: configCount, registry: registryCount };
}

async function registryCount(artifactsDir: string): Promise<number> {
  try {
    const raw = JSON.parse(await fsp.readFile(path.join(artifactsDir, 'kill-switches.json'), 'utf8')) as { units?: Record<string, unknown> };
    return Object.keys(raw.units ?? {}).length;
  } catch {
    return 0;
  }
}

function configCount(raw: Record<string, unknown>): number {
  const kill = raw['kill'];
  if (typeof kill !== 'object' || kill === null) return 0;
  const units = (kill as Record<string, unknown>)['units'];
  return typeof units === 'object' && units !== null && !Array.isArray(units) ? Object.keys(units).length : 0;
}

function res(check: string, status: CheckResult['status'], summary: string, details: string[]): CheckResult {
  return { check, status, severity: 'error', summary, details };
}

const emergencyCheck: GateCheck = {
  id: 'kill-emergency-all:global',
  name: 'TA_KILL_ALL emergency switch',
  severity: 'error',
  description: 'Global TA_KILL_ALL=original|port override that beats every other kill signal and fails the gate while active; audited, warn-once, and acknowledgeable with TA_KILL_ALL_ACK=1.',
  run(gctx: GateContext): Promise<CheckResult> {
    const id = 'kill-emergency-all:global';
    return (async (): Promise<CheckResult> => {
      try {
        const value = process.env['TA_KILL_ALL'];
        const file = emergencyPath(gctx.config.artifactsDir);
        const audit = await readEmergency(file);

        if (typeof value !== 'string' || value === '') {
          const last = audit.activations[audit.activations.length - 1];
          return res(id, 'pass', 'emergency switch disarmed — per-unit signals govern again', [
            'TA_KILL_ALL is unset; precedence returns to TA_UNIT_* env > config kill section > registry > default port',
            ...(last !== undefined ? [`last activation: ${last.value} at ${last.seenAt} (disarmed since)`] : ['never activated in this project']),
          ]);
        }
        if (value !== 'original' && value !== 'port') {
          return res(id, 'fail', `TA_KILL_ALL=${value} is invalid — must be original|port or unset`, [
            'the emergency switch refuses unknown values rather than guessing a side',
            'unset it (remove from the environment) or set it to original|port deliberately',
          ]);
        }

        const overridden = countOverriddenSignals();
        overridden.config = configCount(gctx.config.raw);
        overridden.registry = await registryCount(gctx.config.artifactsDir);
        const total = overridden.env + overridden.config + overridden.registry;

        const now = new Date().toISOString();
        const firstSighting = !audit.activations.some((a) => a.value === value);
        audit.activations.push({ seenAt: now, value, overridden: total });
        if (audit.activations.length > ACTIVATION_CAP) audit.activations = audit.activations.slice(audit.activations.length - ACTIVATION_CAP);
        const ackEnv = process.env['TA_KILL_ALL_ACK'];
        const ack = ackEnv === '1' || ackEnv === 'true';
        if (ack && audit.acknowledged === null) audit.acknowledged = now;
        try {
          await writeEmergency(file, audit);
        } catch (err) {
          gctx.log.warn(`kill-emergency-all: audit write failed: ${err instanceof Error ? err.message : String(err)}`);
        }

        if (firstSighting && !ack) {
          gctx.log.warn(`kill-emergency-all: GLOBAL KILL — TA_KILL_ALL=${value} overrides ${total} other signal(s) and fails every gate until unset (acknowledge with TA_KILL_ALL_ACK=1)`);
        }
        return res(id, 'fail', `TA_KILL_ALL=${value} active — global override, nothing ships on the losing side`, [
          `global precedence: TA_KILL_ALL beats ${overridden.env} TA_UNIT_* env flag(s), ${overridden.config} config unit(s), and ${overridden.registry} registry switch(es)`,
          `effective side for every unit: ${value}`,
          firstSighting ? 'first sighting — loud warning issued this run' : `warn-once: warning already issued at ${audit.activations.find((a) => a.value === value)?.seenAt ?? '—'}; subsequent sightings stay quiet`,
          ack ? `acknowledged at ${audit.acknowledged ?? now} (TA_KILL_ALL_ACK=1) — no further loud warnings` : 'unacknowledged — acknowledge with TA_KILL_ALL_ACK=1 once the response is in motion',
          'audit trail: .ta/kill-emergency.json (activations capped at 100)',
        ]);
      } catch (err) {
        return res(id, 'fail', `internal error: ${err instanceof Error ? err.message : String(err)}`, []);
      }
    })();
  },
};

const m: Module = {
  id: 'kill-emergency-all',
  name: 'Emergency All',
  category: 'kill',
  description: 'Gate check for the TA_KILL_ALL=original|port global switch: it overrides every per-unit signal, fails the gate while armed, audits each activation, warns loudly only once, and supports explicit acknowledgment.',
  keywords: ['emergency', 'global', 'kill-all', 'precedence', 'audit', 'warn-once'],
  features: [
    { id: 'kill-emergency-all:global-switch', name: 'Global switch', description: 'One environment variable flips every unit to the original (or the port) at once; while armed the check fails the gate with the effective global side spelled out.', kind: 'check' },
    { id: 'kill-emergency-all:override-precedence', name: 'Override precedence', description: 'TA_KILL_ALL sits above TA_UNIT_* env flags, the config kill section, and the switch registry; the check reports exactly how many signals per layer are being overridden.', kind: 'policy' },
    { id: 'kill-emergency-all:emergency-audit', name: 'Emergency audit', description: 'Each sighting appends {seenAt, value, overridden count} to .ta/kill-emergency.json (capped at 100), so the post-mortem knows when the panic started and what it silenced.', kind: 'check' },
    { id: 'kill-emergency-all:warn-once', name: 'Warn once', description: 'The loud global warning fires only on the first sighting of a given value; later runs say so quietly, and TA_KILL_ALL_ACK=1 marks it acknowledged while the gate still fails.', kind: 'policy' },
  ],
  register(ctx) {
    try {
      ctx.registerCheck(emergencyCheck);
    } catch (err) {
      ctx.log.warn(`kill-emergency-all registration failed: ${String(err)}`);
    }
  },
};

export default m;
