import path from 'node:path';
import { promises as fsp } from 'node:fs';
import { atomicWrite } from '../../util.js';
import type { CommandSpec, Module } from '../../types.js';

function gitlabYml(): string {
  const lines: string[] = [
    '# .gitlab-ci.yml — emitted by typescript-anything (`ta emit-ci-gitlab`).',
    '# Stages: record → verify → gate. .ta/ artifacts carry evidence between stages',
    '# and expire after 1 week.',
    'stages:',
    '  - record',
    '  - verify',
    '  - gate',
    '',
    'default:',
    '  image: node:22',
    '',
    'ta-record:',
    '  stage: record',
    '  script:',
    '    - npm ci',
    '    - npx ta record',
    '  artifacts:',
    '    paths:',
    '      - .ta/',
    '    expire_in: 1 week',
    '  rules:',
    "    - if: '$CI_PIPELINE_SOURCE == \"merge_request_event\"'",
    "    - if: '$CI_COMMIT_BRANCH == $CI_DEFAULT_BRANCH'",
    '',
    'ta-verify:',
    '  stage: verify',
    '  needs: [ta-record]',
    '  script:',
    '    - npm ci',
    '    - npx ta replay',
    '    - npx ta diff',
    '  artifacts:',
    '    paths:',
    '      - .ta/',
    '    expire_in: 1 week',
    '  rules:',
    "    - if: '$CI_PIPELINE_SOURCE == \"merge_request_event\"'",
    "    - if: '$CI_COMMIT_BRANCH == $CI_DEFAULT_BRANCH'",
    '',
    'ta-gate:',
    '  stage: gate',
    '  needs: [ta-record, ta-verify]',
    '  script:',
    '    - npm ci',
    '    - npx ta gate',
    '  artifacts:',
    '    when: always',
    '    paths:',
    '      - .ta/',
    '    expire_in: 1 week',
    '  rules:',
    "    - if: '$CI_PIPELINE_SOURCE == \"merge_request_event\"'",
    "    - if: '$CI_COMMIT_BRANCH == $CI_DEFAULT_BRANCH'",
    '',
  ];
  return lines.join('\n');
}

const emitCiGitlab: CommandSpec = {
  name: 'emit-ci-gitlab',
  summary: 'Write .gitlab-ci.yml — record/verify/gate stages on a Node image with .ta/ artifacts (1 week expiry).',
  description:
    'Emits a GitLab CI pipeline with three stages (record, verify, gate), a node:22 default image, needs-based job ordering, and .ta/ artifacts carrying evidence between stages with a 1-week expiry. Rules sketch runs merge requests and the default branch. Refuses to overwrite without --force.',
  usage: 'ta emit-ci-gitlab [--force]',
  run: async (args, ctx) => {
    const force = args.flags.force === true || args.flags.force === 'true';
    const root = ctx.config.root;
    const out = path.join(root, '.gitlab-ci.yml');
    let exists = false;
    try { await fsp.access(out); exists = true; } catch { /* not written yet */ }
    if (exists && !force) {
      ctx.log.error('.gitlab-ci.yml already exists — pass --force to overwrite');
      return 2;
    }
    await atomicWrite(out, gitlabYml());
    ctx.log.info('wrote .gitlab-ci.yml (stages: record, verify, gate; node:22 image; .ta/ artifacts expire in 1 week)');
    return 0;
  },
};

const m: Module = {
  id: 'adapter-ci-gitlab',
  name: 'GitLab CI Adapter',
  category: 'adapters',
  description: 'Emits a .gitlab-ci.yml pipeline with record/verify/gate stages on a Node image, .ta/ artifacts with 1-week expiry, and a rules sketch.',
  keywords: ['gitlab', 'ci', 'pipeline', 'stages', 'artifacts'],
  features: [
    { id: 'adapter-ci-gitlab:gitlab-emit', name: 'GitLab emit', description: 'ta emit-ci-gitlab writes .gitlab-ci.yml atomically, refusing to overwrite an existing pipeline without --force (exit 2).', kind: 'command' },
    { id: 'adapter-ci-gitlab:stage-define', name: 'Stage define', description: 'Defines the record → verify → gate stages with three jobs (ta-record, ta-verify, ta-gate) wired by needs so replay/diff consume recorded artifacts and the gate consumes both.', kind: 'command' },
    { id: 'adapter-ci-gitlab:artifact-expiry', name: 'Artifact expiry', description: 'Every job declares .ta/ artifacts with expire_in: 1 week (the gate uploads with when: always so evidence survives failures).', kind: 'command' },
    { id: 'adapter-ci-gitlab:rules-sketch', name: 'Rules sketch', description: 'Each job carries rules running on merge_request_event pipelines and the default branch, ready to extend with tags/paths filters.', kind: 'command' },
  ],
  register(ctx) {
    ctx.registerCommand(emitCiGitlab);
  },
};

export default m;
