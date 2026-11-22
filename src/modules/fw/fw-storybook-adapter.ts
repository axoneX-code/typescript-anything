import { readdirSync, readFileSync, type Dirent } from 'node:fs';
import path from 'node:path';
import type { Analyzer, AnalyzeContext, Corpus, Finding, Module, Rng } from '../../types.js';

/**
 * fw-storybook-adapter — stories as replay case corpus: the analyzer audits
 * CSF files (argTypes control validity, play()/satisfies Meta snapshots, legacy
 * CSF2 objects, .jsx rename map) and the corpus generator re-reads story args
 * at generate-time and applies seeded adversarial mutations for ta record/fuzz.
 */

const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', '.ta', '.next', 'coverage', 'out']);
const VALID_CONTROL = new Set(['array', 'boolean', 'check', 'color', 'date', 'file', 'inline', 'number', 'object', 'radio', 'range', 'select', 'text']);

let projectRoot = '';

function walkStoryFiles(root: string, limit: number): string[] {
  const out: string[] = [];
  const stack: string[] = [root];
  while (stack.length > 0 && out.length < limit) {
    const dir = stack.pop();
    if (dir === undefined) break;
    let entries: Dirent[];
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      if (SKIP_DIRS.has(e.name)) continue;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) stack.push(full);
      else if (e.isFile() && /\.stories\.(ts|tsx|js|jsx|mjs)$/.test(e.name)) {
        out.push(full);
        if (out.length >= limit) break;
      }
    }
  }
  return out;
}

function balancedBody(text: string, openIdx: number, max = 4000): string | null {
  let depth = 0;
  for (let i = openIdx; i < text.length && i < openIdx + max; i++) {
    const ch = text[i];
    if (ch === '{') depth++;
    else if (ch === '}') { depth--; if (depth === 0) return text.slice(openIdx, i + 1); }
  }
  return null;
}

function extractStories(text: string): { name: string; argsText: string }[] {
  const out: { name: string; argsText: string }[] = [];
  const re = /export\s+const\s+(\w+)\s*=\s*\{/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    const braceIdx = text.indexOf('{', m.index + m[0].length - 1);
    if (braceIdx < 0) continue;
    const body = balancedBody(text, braceIdx);
    if (!body) continue;
    const argsMatch = /\bargs\s*:\s*/.exec(body);
    if (!argsMatch) continue;
    const argsBrace = body.indexOf('{', argsMatch.index + argsMatch[0].length);
    if (argsBrace < 0) continue;
    const argsText = balancedBody(body, argsBrace);
    if (argsText) out.push({ name: m[1], argsText });
  }
  return out;
}

function parseArgsObj(raw: string): Record<string, unknown> | null {
  const normalized = raw
    .replace(/([{,]\s*)([A-Za-z_$][\w$]*)\s*:/g, '$1"$2":')
    .replace(/'/g, '"')
    .replace(/,(\s*[}\]])/g, '$1');
  try {
    const parsed: unknown = JSON.parse(normalized);
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function mutateArgs(args: Record<string, unknown>, rng: Rng, depth: number): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(args)) {
    if (typeof value === 'boolean') out[key] = rng.bool() ? !value : value;
    else if (typeof value === 'number') out[key] = value + rng.int(-3, 3);
    else if (typeof value === 'string' && depth === 0) out[key] = value + rng.hex(2);
    else if (typeof value === 'object' && value !== null && depth < 2) {
      out[key] = Array.isArray(value)
        ? value.slice(0, Math.max(1, value.length - rng.int(0, 1)))
        : mutateArgs(value as Record<string, unknown>, rng, depth + 1);
    } else out[key] = value;
  }
  return out;
}

const analyzer: Analyzer = {
  id: 'fw-storybook-adapter',
  name: 'Storybook',
  description: 'Audits CSF story files (argTypes, snapshots, port map) and turns story args into replayable corpus cases.',
  async analyze(ctx: AnalyzeContext): Promise<Finding[]> {
    const findings: Finding[] = [];
    const storyFiles = ctx.files.filter((f) => /\.stories\.(ts|tsx|js|jsx|mjs)$/.test(f.path) && typeof f.text === 'string');
    let playFns = 0;
    let csf3Typed = 0;
    let csf2Legacy = 0;
    for (const f of storyFiles) {
      const text = f.text as string;
      let cm: RegExpExecArray | null;
      const controlRe = /control\s*:\s*(?:\{\s*type\s*:\s*)?['"](\w+)['"]/g;
      while ((cm = controlRe.exec(text)) !== null) {
        if (!VALID_CONTROL.has(cm[1])) {
          findings.push({
            analyzer: 'fw-storybook-adapter', file: f.path, severity: 'warn',
            message: `argtypes: control type '${cm[1]}' is not a Storybook control addon type — the control panel falls back to no-op; valid: ${[...VALID_CONTROL].slice(0, 8).join(', ')} …`,
          });
        }
      }
      if (/play\s*:\s*(async\s*)?\(/.test(text)) playFns++;
      if (/satisfies\s+Meta/.test(text)) csf3Typed++;
      if (/export\s+default\s*\{[^}]*title\s*:/.test(text)) csf2Legacy++;
      if (f.path.endsWith('.jsx')) {
        findings.push({
          analyzer: 'fw-storybook-adapter', file: f.path, severity: 'info',
          message: 'port map: .stories.jsx still plain JSX — rename to .stories.tsx so story arg types are checked by the same tsconfig as the ported components',
        });
      }
      if (/args\s*:\s*\{/.test(text) && !/interface\s+\w+/.test(text) && !/satisfies\s+Meta/.test(text)) {
        findings.push({
          analyzer: 'fw-storybook-adapter', file: f.path, severity: 'info',
          message: 'port map: story args are untyped (no interface, no satisfies Meta) — type them so ported component signature drift surfaces in story files too',
        });
      }
    }
    if (storyFiles.length > 0) {
      findings.push({
        analyzer: 'fw-storybook-adapter', file: 'src/stories', severity: 'info',
        message: `snapshots: ${playFns} play() interaction function(s), ${csf3Typed} satisfies Meta file(s), ${csf2Legacy} legacy CSF2 default-export file(s) across ${storyFiles.length} story file(s)`,
      });
    }
    return findings;
  },
};

const corpus: Corpus = {
  id: 'fw-storybook-adapter:stories-corpus',
  name: 'Storybook Stories Corpus',
  category: 'fw',
  description: 'Generates replay cases from CSF story args with seeded adversarial mutations.',
  generate(rng: Rng): unknown {
    const files = walkStoryFiles(projectRoot, 64);
    if (files.length === 0) return { unit: 'storybook:absent', input: { note: 'no .stories.* files under the project root' } };
    const file = files[rng.int(0, files.length - 1)];
    let text = '';
    try { text = readFileSync(file, 'utf8'); } catch { return { unit: 'storybook:unread', input: { file: path.basename(file) } }; }
    const stories = extractStories(text);
    if (stories.length === 0) return { unit: `${path.basename(file)}:meta`, input: { file: path.basename(file) } };
    const story = stories[rng.int(0, stories.length - 1)];
    const parsed = parseArgsObj(story.argsText);
    if (!parsed) return { unit: story.name, input: story.argsText, meta: { file: path.basename(file), raw: true } };
    return { unit: story.name, input: mutateArgs(parsed, rng, 0), meta: { file: path.basename(file) } };
  },
};

const m: Module = {
  id: 'fw-storybook-adapter',
  name: 'Storybook',
  category: 'fw',
  description:
    'Treats CSF stories as a replay case corpus (argTypes audits, play()/Meta snapshot checks, .jsx port map) with seeded adversarial arg mutations.',
  keywords: ['storybook', 'csf', 'stories', 'corpus', 'replay'],
  features: [
    { id: 'fw-storybook-adapter:stories-to-cases', name: 'Stories to cases', description: 'registerCorpus generator re-reads .stories.* files at generate-time, extracts story args, and emits mutated replay inputs deterministic in the seeded rng.', kind: 'corpus' },
    { id: 'fw-storybook-adapter:argtypes', name: 'Argtypes', description: 'Validates argTypes control values against the Storybook control addon set and warns on unknown control types.', kind: 'analyzer' },
    { id: 'fw-storybook-adapter:snapshots', name: 'Snapshots', description: 'Inventories play() interaction functions, satisfies Meta (typed CSF3) and legacy CSF2 default-export story files.', kind: 'detector' },
    { id: 'fw-storybook-adapter:port-map', name: 'Port map', description: 'Flags .stories.jsx files needing the .tsx rename and untyped args blocks so story files track the component port.', kind: 'analyzer' },
  ],
  register(ctx) {
    projectRoot = ctx.config.root;
    try { ctx.registerAnalyzer(analyzer); } catch { ctx.log.warn('fw-storybook-adapter: analyzer registration skipped'); }
    try { ctx.registerCorpus(corpus); } catch { ctx.log.warn('fw-storybook-adapter: corpus registration skipped'); }
  },
};

export default m;
