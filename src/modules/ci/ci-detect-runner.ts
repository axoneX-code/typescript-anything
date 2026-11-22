import { platform } from 'node:os';
import type { CheckResult, GateCheck, GateContext, Module, ModuleContext } from '../../types.js';

/**
 * ci-detect-runner — a gate check that probes process.env for CI markers
 * (GitHub Actions, GitLab CI, CircleCI, Jenkins, Buildkite, Drone, Azure
 * Pipelines, TeamCity, generic CI), derives a runner id for the detected
 * platform, produces the platform's annotation command format, and masks
 * secret-shaped env values out of anything it prints.
 */

const CI_MARKERS: ReadonlyArray<readonly [string, string]> = [
  ['GITHUB_ACTIONS', 'github-actions'],
  ['GITLAB_CI', 'gitlab-ci'],
  ['CIRCLECI', 'circleci'],
  ['BUILDKITE', 'buildkite'],
  ['DRONE', 'drone'],
  ['TF_BUILD', 'azure-pipelines'],
  ['TEAMCITY_VERSION', 'teamcity'],
  ['JENKINS_URL', 'jenkins'],
];

const SECRET_NAME = /(^|_)(TOKEN|SECRET|PASSWORD|PASSWD|API_?KEY|PRIVATE_?KEY|CREDENTIALS?|ACCESS_?KEY)(_|$)/i;

function envValue(name: string): string {
  const v = process.env[name];
  return typeof v === 'string' ? v : '';
}

function detectCi(): { ci: string; marker: string } {
  for (const [name, ci] of CI_MARKERS) {
    if (envValue(name) !== '') return { ci, marker: name };
  }
  if (envValue('CI') !== '') return { ci: 'generic-ci', marker: 'CI' };
  return { ci: 'local', marker: '(none)' };
}

function runnerId(ci: string): string {
  if (ci === 'github-actions') {
    const osType = envValue('ImageOSType');
    return `github:${envValue('RUNNER_NAME') || 'hosted-runner'}${osType ? `/${osType}` : ''}`;
  }
  if (ci === 'gitlab-ci') return `gitlab:runner-${envValue('CI_RUNNER_ID') || 'unknown'}`;
  if (ci === 'local') return `local:${platform()}`;
  return `${ci}:${platform()}`;
}

function annotateCmd(ci: string, msg: string): string {
  if (ci === 'github-actions') return `::error title=ta::${msg.replaceAll('%', '%25').replaceAll('\r', '%0D').replaceAll('\n', '%0A').replaceAll(':', '%3A')}`;
  if (ci === 'azure-pipelines') return `##vso[task.logissue type=error;]${msg}`;
  if (ci === 'gitlab-ci') return `echo "ta: ${msg}"`;
  return `ta: ${msg}`;
}

function maskSecrets(text: string): { text: string; names: string[] } {
  let out = text;
  const names: string[] = [];
  for (const [name, value] of Object.entries(process.env)) {
    if (!SECRET_NAME.test(name) || typeof value !== 'string' || value.length < 8) continue;
    names.push(name);
    if (out.includes(value)) out = out.split(value).join(`[masked:${name}]`);
  }
  return { text: out, names };
}

const m: Module = {
  id: 'ci-detect-runner',
  name: 'Detect Runner',
  category: 'ci',
  description: 'A gate check that detects the current CI platform from env markers, derives a runner id, emits the platform’s annotation format, and masks secret-shaped env values before printing.',
  keywords: ['ci', 'runner', 'detect', 'env', 'annotations', 'mask', 'secrets'],
  features: [
    { id: 'ci-detect-runner:env-probe', name: 'Env probe', description: 'Probes nine env markers in a fixed order (GITHUB_ACTIONS, GITLAB_CI, CIRCLECI, BUILDKITE, DRONE, TF_BUILD, TEAMCITY_VERSION, JENKINS_URL, CI) and reports which one matched.', kind: 'detector' },
    { id: 'ci-detect-runner:runner-id', name: 'Runner id', description: 'Derives a platform-aware runner id — github:<RUNNER_NAME>/<ImageOSType>, gitlab:runner-<CI_RUNNER_ID>, or <ci>:<os.platform()> for everything else, including local runs.', kind: 'detector' },
    { id: 'ci-detect-runner:annotate', name: 'Annotate', description: 'Produces the detected platform’s annotation command — ::error for GitHub Actions, ##vso[task.logissue] for Azure Pipelines, echo for GitLab, plain text otherwise — and stores the probe result for other ci modules.', kind: 'utility' },
    { id: 'ci-detect-runner:mask-secrets', name: 'Mask secrets', description: 'Any env var whose NAME matches the secret pattern contributes its value to a mask set; occurrences of those values in this check’s summary/details are replaced with [masked:<NAME>] before printing — values are never printed raw.', kind: 'detector' },
  ],
  register(ctx: ModuleContext) {
    const store = ctx.store;
    const check: GateCheck = {
      id: 'ci-detect-runner:runner-probe',
      name: 'CI runner detection',
      severity: 'warn',
      description: 'Detects the CI platform from env, reports the runner id, and masks secret-shaped values.',
      run(gctx: GateContext): CheckResult {
        const id = 'ci-detect-runner:runner-probe';
        void gctx;
        try {
          const { ci, marker } = detectCi();
          const runner = runnerId(ci);
          const shell = envValue('SHELL') || envValue('ComSpec') || 'sh';
          const sample = annotateCmd(ci, `detected ${ci} on ${runner}`);
          const raw = `ci=${ci} (marker: ${marker}); runner=${runner}; shell=${shell}; annotate=${sample}`;
          const masked = maskSecrets(raw);
          try {
            store.set('ci-detect-runner:probe', { ci, marker, runner, shell, isCI: ci !== 'local', maskableEnvVars: masked.names.length });
          } catch {
            /* store unavailable — the details below still carry the probe */
          }
          const details = [
            masked.text,
            `env probe: ${CI_MARKERS.length + 1} markers checked in order — matched '${marker}' → ${ci}`,
            `mask: ${masked.names.length} secret-shaped env var${masked.names.length === 1 ? '' : 's'} (${masked.names.length === 0 ? 'none found' : masked.names.slice(0, 8).join(', ')}) — their values are replaced with [masked:<NAME>] in any line this check prints`,
          ];
          return { check: id, status: 'pass', severity: 'warn', summary: `runner detected: ${ci} (${runner}) — ${masked.names.length} maskable env var(s), values never printed`, details };
        } catch (err) {
          return { check: id, status: 'fail', severity: 'warn', summary: `internal error: ${err instanceof Error ? err.message : String(err)}`, details: [] };
        }
      },
    };
    ctx.registerCheck(check);
  },
};

export default m;
