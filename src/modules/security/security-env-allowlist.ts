import type { CheckResult, GateCheck, Module } from '../../types.js';

/**
 * security-env-allowlist — scrubs the environment before handing it to a
 * subprocess: an explicit allowlist wins only for non-secret names, a deny
 * family (secret-shaped names and known provider prefixes) always wins,
 * dropped names are audited (names only — values are never printed), and
 * a gate check proves the scrubber on a synthetic env with planted secrets
 * plus a live audit of the current process env.
 */

const ALLOW_EXACT: ReadonlySet<string> = new Set(['PATH', 'HOME', 'LANG', 'LC_ALL', 'TZ', 'TMPDIR', 'SHELL', 'USER', 'CI', 'NODE_ENV', 'npm_config_registry']);
const ALLOW_PREFIXES: readonly string[] = ['LC_'];
const DENY_PREFIXES: readonly string[] = ['AWS_', 'GITHUB_', 'GITLAB_', 'NPM_', 'GCP_', 'GOOGLE_', 'DOCKER_', 'SSH_', 'OPENAI_', 'ANTHROPIC_', 'STRIPE_', 'SLACK_'];
const SECRET_SHAPE = /(secret|token|password|passphrase|credential|auth|apikey|api_key|private)/i;

export interface ScrubResult { safe: Record<string, string>; dropped: string[]; kept: string[] }

/** Decide a single variable name: deny wins over allow, allow wins over drop-by-default. */
export function verdictFor(name: string): 'allow' | 'deny' | 'drop' {
  if (SECRET_SHAPE.test(name)) return 'deny';
  if (DENY_PREFIXES.some((p) => name.startsWith(p))) return 'deny';
  if (ALLOW_EXACT.has(name)) return 'allow';
  if (ALLOW_PREFIXES.some((p) => name.startsWith(p))) return 'allow';
  return 'drop';
}

/** Scrub an env record: keep allowed vars, refuse secret-shaped ones, drop unknown ones; audit names only. */
export function scrubEnv(env: Record<string, string>): ScrubResult {
  const safe: Record<string, string> = {};
  const dropped: string[] = [];
  const kept: string[] = [];
  for (const [name, value] of Object.entries(env)) {
    const verdict = verdictFor(name);
    if (verdict === 'allow') { safe[name] = value; kept.push(name); }
    else if (verdict === 'deny') { dropped.push(name); }
    else { dropped.push(name); }
  }
  return { safe, dropped, kept };
}

const SYNTHETIC: Record<string, string> = {
  PATH: '/usr/bin:/bin',
  LANG: 'C.UTF-8',
  NODE_ENV: 'test',
  AWS_SECRET_ACCESS_KEY: 'planted-not-a-real-secret',
  GITHUB_TOKEN: 'planted-not-a-real-token',
  npm_config__auth_token: 'planted-npm-token',
  MY_API_KEY: 'planted-api-key',
  DATABASE_PASSWORD: 'planted-password',
  HUSKY: '0',
};

const envAllowlistCheck: GateCheck = {
  id: 'security-env-allowlist:scrub',
  name: 'Env scrubber self-test',
  severity: 'error',
  description: 'Proves the env scrubber on a synthetic env with planted secrets, then audits the current process env (names only) without printing values.',
  run: (): CheckResult => {
    const id = 'security-env-allowlist:scrub';
    const { safe, dropped, kept } = scrubEnv(SYNTHETIC);
    const problems: string[] = [];
    for (const mustKeep of ['PATH', 'LANG', 'NODE_ENV']) {
      if (!(mustKeep in safe)) problems.push(`allowed variable '${mustKeep}' was not kept`);
    }
    for (const mustDrop of ['AWS_SECRET_ACCESS_KEY', 'GITHUB_TOKEN', 'npm_config__auth_token', 'MY_API_KEY', 'DATABASE_PASSWORD', 'HUSKY']) {
      if (mustDrop in safe) problems.push(`secret-shaped variable '${mustDrop}' leaked into the safe env`);
    }
    const liveDropped = scrubEnv(process.env as Record<string, string>).dropped;
    const details = [
      `synthetic env: ${kept.length} kept (${kept.join(', ')}), ${dropped.length} dropped (names only: ${dropped.join(', ')})`,
      `audit: values are never printed — the scrub trail records names and verdicts only`,
      `live env: ${liveDropped.length} secret-shaped name(s) present in this process (names only${liveDropped.length > 0 ? `: ${liveDropped.slice(0, 12).join(', ')}` : ''}) — scrub before spawning subprocesses`,
    ];
    if (problems.length > 0) {
      return { check: id, status: 'fail', severity: 'error', summary: `env scrubber regression: ${problems.length} verdict(s) wrong`, details: [...details, ...problems] };
    }
    if (dropped.length !== 6 || kept.length !== 3) {
      return { check: id, status: 'fail', severity: 'error', summary: `env scrubber miscounted: kept ${kept.length}, dropped ${dropped.length} (expected 3/6)`, details };
    }
    return { check: id, status: 'pass', severity: 'error', summary: `env scrubber: ${kept.length} benign vars kept, all ${dropped.length} planted secrets dropped; ${liveDropped.length} live secret-shaped name(s) audited (names only)`, details };
  },
};

const m: Module = {
  id: 'security-env-allowlist',
  name: 'Env Allowlist',
  category: 'security',
  description: 'Scrubs the environment for subprocess spawns: a small allowlist (PATH, locale, NODE_ENV, npm registry), a deny family for secret-shaped and provider-prefixed names, and an audit that records names but never values.',
  keywords: ['env', 'allowlist', 'subprocess', 'secrets', 'scrub', 'security'],
  features: [
    { id: 'security-env-allowlist:allowlist', name: 'Allowlist', description: 'PATH/HOME/LANG/LC_ALL/TZ/TMPDIR/SHELL/USER/CI/NODE_ENV/npm_config_registry plus LC_* prefixes survive the scrub; everything not on the list defaults to dropped.', kind: 'policy' },
    { id: 'security-env-allowlist:deny', name: 'Deny family', description: 'Names matching the secret shape (secret/token/password/credential/auth/api key) or provider prefixes (AWS_, GITHUB_, NPM_, SSH_, …) are always refused, allowlist or not.', kind: 'policy' },
    { id: 'security-env-allowlist:scrub', name: 'Scrub', description: 'scrubEnv(env) returns { safe, dropped, kept } — a ready-to-spawn env record plus the audit lists; the gate check proves it on a synthetic env with six planted secrets.', kind: 'utility' },
    { id: 'security-env-allowlist:audit', name: 'Audit', description: 'Every verdict is recorded by name only — values never appear in reports, including the live audit of the current process env.', kind: 'check' },
  ],
  register(ctx) {
    try { ctx.registerCheck(envAllowlistCheck); } catch (err) { ctx.log.warn(`security-env-allowlist: registration failed: ${String(err)}`); }
  },
};

export default m;
