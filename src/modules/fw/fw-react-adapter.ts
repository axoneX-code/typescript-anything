import { promises as fsp } from 'node:fs';
import path from 'node:path';
import type { Analyzer, AnalyzeContext, Finding, Module } from '../../types.js';

/**
 * fw-react-adapter — React constraints for ported units: Rules of Hooks
 * violations (brace-depth scan), browser-global usage at module scope (SSR),
 * non-deterministic render values (hydration traps), and remaining .jsx
 * entry points that the JS->TS port still needs to rename to .tsx.
 */

const HOOK_CALL_RE = /\buse[A-Z]\w*\s*\(/;
const REACT_HINT_RE = /(from\s+['"]react['"]|require\(\s*['"]react['"]\s*\)|React\.createElement|<[A-Za-z][A-Za-z0-9.]*[\s/>])/;
const BROWSER_GLOBAL_RE = /\b(window|document|localStorage|sessionStorage|navigator)\b/;
const NONDET_RE = /\b(Date\.now\(\)|Math\.random\(\)|new Date\()/;
const COND_KW_RE = /\b(if|else|for|while|switch|catch|try)\b/;
const FN_KW_RE = /(=>|function\b|\.map\(|\.forEach\(|\.then\(|setTimeout\(|setInterval\()/;

interface BlockScan {
  hookViolations: number[];
  browserTopLevel: number[];
  nondeterministic: number[];
}

function scanBlocks(text: string): BlockScan {
  const lines = text.split('\n');
  const stack: string[] = [];
  const hookViolations: number[] = [];
  const browserTopLevel: number[] = [];
  const nondeterministic: number[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const inner = stack.length > 0 ? stack[stack.length - 1] : 'top';
    const inlineCond = /(if|else|for|while)\s*\(.*\)\s*\{?\s*use[A-Z]/.test(line) || /\?\s*use[A-Z]/.test(line) || /&&\s*use[A-Z]/.test(line);
    if (HOOK_CALL_RE.test(line) && (inlineCond || inner === 'cond' || inner === 'fn')) hookViolations.push(i + 1);
    if (inner === 'top' && BROWSER_GLOBAL_RE.test(line) && !/typeof\s+\w+\s*===?\s*['"]undefined['"]/.test(line)) browserTopLevel.push(i + 1);
    if (NONDET_RE.test(line)) nondeterministic.push(i + 1);
    const opens = (line.match(/\{/g) ?? []).length;
    const closes = (line.match(/\}/g) ?? []).length;
    for (let c = 0; c < closes && stack.length > 0; c++) stack.pop();
    let net = opens - closes;
    if (opens === closes && closes > 0 && /\}\s*(else|catch|finally)\b/.test(line)) net = 1;
    const kind = COND_KW_RE.test(line) ? 'cond' : FN_KW_RE.test(line) ? 'fn' : 'other';
    for (let n = 0; n < net; n++) stack.push(kind);
  }
  return { hookViolations, browserTopLevel, nondeterministic };
}

async function depNames(root: string): Promise<Set<string>> {
  const names = new Set<string>();
  try {
    const pkg = JSON.parse(await fsp.readFile(path.join(root, 'package.json'), 'utf8')) as Record<string, unknown>;
    for (const key of ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']) {
      const v = pkg[key];
      if (typeof v === 'object' && v !== null && !Array.isArray(v)) {
        for (const name of Object.keys(v as Record<string, unknown>)) names.add(name);
      }
    }
  } catch {
    /* no readable package.json — dependency set stays empty */
  }
  return names;
}

const analyzer: Analyzer = {
  id: 'fw-react-adapter',
  name: 'React',
  description: 'Rules of Hooks, SSR-safe module scope, hydration determinism and JSX entrypoint notes for ported React units.',
  async analyze(ctx: AnalyzeContext): Promise<Finding[]> {
    const findings: Finding[] = [];
    const deps = await depNames(ctx.projectRoot);
    const candidates = ctx.files.filter(
      (f) => ['jsx', 'tsx', 'js', 'ts'].includes(f.ext) && typeof f.text === 'string' && REACT_HINT_RE.test(f.text),
    );
    let hookHits = 0;
    let ssrHits = 0;
    let hydrationHits = 0;
    let jsxEntries = 0;
    for (const f of candidates) {
      const text = f.text as string;
      const scan = scanBlocks(text);
      if (scan.hookViolations.length > 0) {
        hookHits += scan.hookViolations.length;
        findings.push({
          analyzer: 'fw-react-adapter', file: f.path, line: scan.hookViolations[0], severity: 'error',
          message: `Rules of Hooks: ${scan.hookViolations.length} conditional/nested hook call(s) around line(s) ${scan.hookViolations.slice(0, 8).join(', ')} — hooks must run unconditionally at the top level of the component or custom hook`,
        });
      }
      if (scan.browserTopLevel.length > 0) {
        ssrHits += scan.browserTopLevel.length;
        findings.push({
          analyzer: 'fw-react-adapter', file: f.path, line: scan.browserTopLevel[0], severity: 'warn',
          message: `SSR guard: browser global(s) at module scope line(s) ${scan.browserTopLevel.slice(0, 6).join(', ')} — this code runs on the server during SSR; move it into useEffect or a 'use client' island`,
        });
      }
      if (scan.nondeterministic.length > 0 && /<[A-Za-z]/.test(text)) {
        hydrationHits += scan.nondeterministic.length;
        findings.push({
          analyzer: 'fw-react-adapter', file: f.path, line: scan.nondeterministic[0], severity: 'warn',
          message: `hydration trap: non-deterministic value(s) at line(s) ${scan.nondeterministic.slice(0, 6).join(', ')} — Math.random/Date.now/new Date during render risks client/server markup mismatch; compute inside useEffect`,
        });
      }
      if (f.ext === 'jsx') {
        jsxEntries++;
        findings.push({
          analyzer: 'fw-react-adapter', file: f.path, severity: 'info',
          message: 'jsx entry: rename .jsx -> .tsx to finish the JS->TS port (keep allowJs until the last rename lands)',
        });
      }
    }
    if (candidates.length > 0 || deps.has('react')) {
      findings.push({
        analyzer: 'fw-react-adapter', file: 'package.json', severity: 'info',
        message: `react ${deps.has('react') ? 'declared' : 'not declared'}: ${candidates.length} react-flavored file(s); hook violations ${hookHits}, module-scope browser access ${ssrHits}, hydration-risk values ${hydrationHits}, .jsx entries ${jsxEntries}`,
      });
    }
    if (candidates.length > 0 && !deps.has('react')) {
      findings.push({
        analyzer: 'fw-react-adapter', file: 'package.json', severity: 'warn',
        message: 'react not found in any package.json dependency section while react-flavored files exist — confirm the framework before porting',
      });
    }
    return findings;
  },
};

const m: Module = {
  id: 'fw-react-adapter',
  name: 'React',
  category: 'fw',
  description:
    'Analyzes ported React units for Rules of Hooks violations, SSR-unsafe module-scope browser access, hydration traps, and remaining .jsx entry points.',
  keywords: ['react', 'hooks', 'ssr', 'hydration', 'jsx'],
  features: [
    { id: 'fw-react-adapter:hook-rules', name: 'Hook rules', description: 'Brace-depth scan flags hook calls inside conditional/loop blocks, inline ternary/&& branches and nested functions (Rules of Hooks).', kind: 'analyzer' },
    { id: 'fw-react-adapter:ssr-guard', name: 'SSR guard', description: 'Flags window/document/localStorage/navigator access at module top level in react-flavored files, since that code executes during server render.', kind: 'analyzer' },
    { id: 'fw-react-adapter:hydration-trap', name: 'Hydration trap', description: 'Flags Math.random()/Date.now()/new Date() in JSX-bearing files where server and client markup can diverge during hydration.', kind: 'analyzer' },
    { id: 'fw-react-adapter:jsx-entry', name: 'JSX entry', description: 'Lists remaining .jsx entry points needing the .tsx rename (with allowJs advice) and cross-checks the react dependency declaration.', kind: 'detector' },
  ],
  register(ctx) {
    try {
      ctx.registerAnalyzer(analyzer);
    } catch {
      ctx.log.warn('fw-react-adapter: analyzer registration skipped (registry rejected it)');
    }
  },
};

export default m;
