import path from 'node:path';
import { promises as fsp } from 'node:fs';
import type { CliContext, CommandSpec, Module } from '../../types.js';

/**
 * ci-dockerfile — `ta ci-docker` generates a four-stage Dockerfile
 * (deps → build → prune → runtime) with BuildKit cache mounts on every npm
 * step, a dev-dependency prune in the third stage, and a nonroot final image
 * (distroless by default, alpine with --runtime alpine).
 */

const DISTROLESS_MAJORS = [18, 20, 22, 24];

function nodeVersion(raw: unknown): number {
  if (typeof raw === 'string' && /^\d+$/.test(raw.trim())) {
    const n = Number.parseInt(raw.trim(), 10);
    if (n > 0) return n;
  }
  return 22;
}

function runtimeBase(runtime: string, node: number): string {
  if (runtime === 'distroless') return `gcr.io/distroless/nodejs${node}`;
  return `node:${node}-alpine`;
}

function dockerfile(node: number, runtime: string, entry: string): string {
  const base = runtimeBase(runtime, node);
  const lines: string[] = [
    '# syntax=docker/dockerfile:1.7',
    '# Dockerfile — emitted by typescript-anything (`ta ci-docker`).',
    `# Four stages: deps → build → prune → runtime (final base: ${base}).`,
    `FROM node:${node}-alpine AS deps`,
    'WORKDIR /app',
    'COPY package.json package-lock.json ./',
    'RUN --mount=type=cache,target=/root/.npm npm ci --ignore-scripts',
    '',
    `FROM node:${node}-alpine AS build`,
    'WORKDIR /app',
    'COPY --from=deps /app/node_modules ./node_modules',
    'COPY . .',
    'RUN --mount=type=cache,target=/root/.npm npm run build --if-present',
    '',
    `FROM node:${node}-alpine AS prune`,
    'WORKDIR /app',
    'COPY package.json package-lock.json ./',
    'COPY --from=build /app/dist ./dist',
    'RUN --mount=type=cache,target=/root/.npm npm ci --omit=dev --ignore-scripts && npm cache clean --force',
    '',
    `FROM ${base} AS runtime`,
    'WORKDIR /app',
    'ENV NODE_ENV=production',
    'COPY --from=prune /app/node_modules ./node_modules',
    'COPY --from=prune /app/dist ./dist',
    'COPY package.json ./',
    runtime === 'distroless' ? 'USER nonroot' : 'USER node',
    `ENTRYPOINT ["node", "${entry}"]`,
    '',
  ];
  return lines.join('\n');
}

const ciDockerCommand: CommandSpec = {
  name: 'ci-docker',
  summary: 'Generate a multi-stage Dockerfile — deps/build/prune/runtime with npm cache mounts, prod-only prune, and a nonroot final image.',
  description:
    'Emits a Dockerfile with four stages: deps (npm ci under a BuildKit cache mount), build (copies node_modules + source, runs the build), prune (production-only reinstall that drops devDependencies and clears the npm cache), and runtime — gcr.io/distroless/nodejs<N> with USER nonroot by default, or node:<N>-alpine with USER node via --runtime alpine. Refuses to overwrite an existing file without --force.',
  usage: 'ta ci-docker [--node 22] [--runtime distroless|alpine] [--entry dist/cli.js] [--out Dockerfile] [--force]',
  run: async (args, ctx: CliContext): Promise<number> => {
    try {
      const node = nodeVersion(args.flags.node);
      const runtimeRaw = typeof args.flags.runtime === 'string' ? args.flags.runtime.trim().toLowerCase() : 'distroless';
      const runtime = runtimeRaw === 'alpine' || runtimeRaw === 'distroless' ? runtimeRaw : 'alpine';
      if (runtime !== runtimeRaw) ctx.log.warn(`ci-docker: unknown runtime '${runtimeRaw}' — fell back to ${runtime} (supported: distroless, alpine)`);
      if (runtime === 'distroless' && !DISTROLESS_MAJORS.includes(node)) {
        ctx.log.warn(`ci-docker: gcr.io/distroless/nodejs${node} may not exist — known distroless majors are ${DISTROLESS_MAJORS.join(', ')}`);
      }
      const entryRaw = typeof args.flags.entry === 'string' ? args.flags.entry.trim().replace(/^\.?\//, '') : '';
      const entry = entryRaw || 'dist/cli.js';
      const root = ctx.config.root;
      const outName = typeof args.flags.out === 'string' && args.flags.out.trim() ? args.flags.out.trim() : 'Dockerfile';
      const out = path.join(root, outName);
      let exists = false;
      try {
        await fsp.access(out);
        exists = true;
      } catch {
        /* not written yet */
      }
      const force = args.flags.force === true || args.flags.force === 'true';
      if (exists && !force) {
        ctx.log.error(`ci-docker: ${outName} already exists — pass --force to overwrite`);
        return 2;
      }
      const tmp = `${out}.tmp`;
      await fsp.writeFile(tmp, dockerfile(node, runtime, entry), 'utf8');
      await fsp.rename(tmp, out);
      ctx.log.table([
        { stage: 'deps', base: `node:${node}-alpine`, action: 'npm ci --ignore-scripts (cache mount)' },
        { stage: 'build', base: `node:${node}-alpine`, action: 'npm run build --if-present (cache mount)' },
        { stage: 'prune', base: `node:${node}-alpine`, action: 'npm ci --omit=dev + npm cache clean' },
        { stage: 'runtime', base: runtimeBase(runtime, node), action: `nonroot runtime, ENTRYPOINT node ${entry}` },
      ]);
      ctx.log.info(`ci-docker: wrote ${outName} — 4 stages, cache mounts on /root/.npm, dev deps pruned, final base ${runtimeBase(runtime, node)} (${runtime === 'distroless' ? 'USER nonroot' : 'USER node'})`);
      if (exists) ctx.log.warn('ci-docker: overwrote an existing Dockerfile (--force)');
      return 0;
    } catch (err) {
      ctx.log.error(`ci-docker: ${err instanceof Error ? err.message : String(err)}`);
      return 2;
    }
  },
};

const m: Module = {
  id: 'ci-dockerfile',
  name: 'Dockerfile',
  category: 'ci',
  description: 'Generates a multi-stage Dockerfile (ta ci-docker): deps → build → prune → runtime with BuildKit npm cache mounts, a production-only prune stage, and a nonroot distroless (or alpine) final image.',
  keywords: ['docker', 'dockerfile', 'multi-stage', 'distroless', 'buildkit', 'cache-mount', 'prune'],
  features: [
    { id: 'ci-dockerfile:multi-stage', name: 'Multi-stage', description: 'Four named stages — deps, build, prune, runtime — keep the final image free of build tooling: node_modules and dist are copied through with COPY --from, never the full build context.', kind: 'generator' },
    { id: 'ci-dockerfile:prune', name: 'Prune', description: 'The prune stage reinstalls with npm ci --omit=dev and runs npm cache clean --force, so devDependencies never reach the runtime layer.', kind: 'generator' },
    { id: 'ci-dockerfile:distroless', name: 'Distroless', description: 'The default runtime stage is gcr.io/distroless/nodejs<N> with USER nonroot; --runtime alpine swaps it for node:<N>-alpine with USER node.', kind: 'generator' },
    { id: 'ci-dockerfile:cache-mount', name: 'Cache mount', description: 'Every RUN step mounts the BuildKit cache at /root/.npm (RUN --mount=type=cache), so npm downloads survive rebuilds and are wiped from the final image by the prune stage.', kind: 'generator' },
  ],
  register(ctx) {
    ctx.registerCommand(ciDockerCommand);
  },
};

export default m;
