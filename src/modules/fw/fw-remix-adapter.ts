import type { Analyzer, AnalyzeContext, Finding, Module } from '../../types.js';

/**
 * fw-remix-adapter — Remix loader/action mapping for ported route modules:
 * loader and action exports (plus clientLoader/clientAction), useLoaderData/
 * useActionData consumers without a matching export, form audit (<Form> vs
 * native <form>), and React Router v7 bridge notes (json()/unstable_ APIs,
 * @remix-run/react imports).
 */

const ROUTE_FILE_RE = /(^|\/)routes?\//;
const LOADER_EXPORT_RE = /export\s+(?:async\s+)?(?:const|function)\s+(client)?[lL]oader\b/;
const ACTION_EXPORT_RE = /export\s+(?:async\s+)?(?:const|function)\s+(client)?[aA]ction\b/;
const REMIX_IMPORT_RE = /from\s+['"]@remix-run\/(react|node|server)['"]/g;
const UNSTABLE_RE = /\bunstable_\w+/g;
const JSON_HELPER_RE = /\bjson\(/;

const analyzer: Analyzer = {
  id: 'fw-remix-adapter',
  name: 'Remix',
  description: 'Loader/action mapping, form audits and React Router v7 bridge notes for ported Remix route modules.',
  async analyze(ctx: AnalyzeContext): Promise<Finding[]> {
    const findings: Finding[] = [];
    const routeFiles = ctx.files.filter(
      (f) => ROUTE_FILE_RE.test(f.path) && ['ts', 'tsx', 'js', 'jsx'].includes(f.ext) && typeof f.text === 'string',
    );
    const remixImportFiles = ctx.files.filter((f) => typeof f.text === 'string' && /@remix-run\//.test(f.text));
    let loaders = 0;
    let actions = 0;
    let formCount = 0;
    let nativeForms = 0;
    let jsonUses = 0;
    let unstableUses = 0;
    for (const f of routeFiles) {
      const text = f.text as string;
      const hasLoader = LOADER_EXPORT_RE.test(text);
      const hasAction = ACTION_EXPORT_RE.test(text);
      if (hasLoader) loaders++;
      if (hasAction) actions++;
      if (!hasLoader && /useLoaderData\s*\(/.test(text)) {
        findings.push({
          analyzer: 'fw-remix-adapter', file: f.path, severity: 'warn',
          message: 'loaders: useLoaderData() without a loader export — the data comes from a parent route; port the parent loader first or the types resolve to any',
        });
      }
      if (!hasAction && /useActionData\s*\(/.test(text)) {
        findings.push({
          analyzer: 'fw-remix-adapter', file: f.path, severity: 'info',
          message: 'actions: useActionData() without an action export — the action lives on a parent route (delegation pattern)',
        });
      }
      const forms = (text.match(/<Form[\s>]/g) ?? []).length;
      const natives = (text.match(/<form[\s>]/g) ?? []).length;
      formCount += forms;
      nativeForms += natives;
      if (/useLoaderData\s*\(/.test(text) && hasLoader && !/loaderData\b/.test(text) && !/:\s*\w+/.test(text)) {
        findings.push({
          analyzer: 'fw-remix-adapter', file: f.path, severity: 'info',
          message: 'loaders: type useLoaderData<typeof loader> so the ported route keeps the loader return type instead of any',
        });
      }
      if (natives > 0 && !/action=/.test(text)) {
        findings.push({
          analyzer: 'fw-remix-adapter', file: f.path, severity: 'warn',
          message: `forms: ${natives} native <form> without action= — a GET form submits to the current URL and loses Remix progressive enhancement; prefer <Form>`,
        });
      }
      if (JSON_HELPER_RE.test(text) && /@remix-run\/node/.test(text)) {
        jsonUses += (text.match(new RegExp(JSON_HELPER_RE.source, 'g')) ?? []).length;
      }
    }
    for (const f of remixImportFiles) {
      const text = f.text as string;
      unstableUses += (text.match(UNSTABLE_RE) ?? []).length;
    }
    if (routeFiles.length > 0 || remixImportFiles.length > 0) {
      findings.push({
        analyzer: 'fw-remix-adapter', file: 'app/root.tsx', severity: 'info',
        message: `loaders/actions: ${loaders} loader(s) and ${actions} action(s) across ${routeFiles.length} route module(s)`,
      });
      findings.push({
        analyzer: 'fw-remix-adapter', file: 'app/root.tsx', severity: 'info',
        message: `forms: ${formCount} <Form> and ${nativeForms} native <form> usage(s); ${routeFiles.filter((f) => /useSubmit|useFetcher/.test(f.text ?? '')).length} route file(s) use useSubmit/useFetcher`,
      });
    }
    if (jsonUses > 0) {
      findings.push({
        analyzer: 'fw-remix-adapter', file: 'app/root.tsx', severity: 'warn',
        message: `bridges: ${jsonUses} json() helper call(s) from @remix-run/node — React Router 7 removes json(); return plain objects or new Response(...) so the port does not have to re-migrate`,
      });
    }
    if (unstableUses > 0) {
      findings.push({
        analyzer: 'fw-remix-adapter', file: 'app/root.tsx', severity: 'warn',
        message: `bridges: ${unstableUses} unstable_* API usage(s) — unstable surface churns between minors; pin versions while porting`,
      });
    }
    if (remixImportFiles.length > 0) {
      const pkgCounts = new Map<string, number>();
      for (const f of remixImportFiles) {
        let m: RegExpExecArray | null;
        REMIX_IMPORT_RE.lastIndex = 0;
        while ((m = REMIX_IMPORT_RE.exec(f.text as string)) !== null) {
          pkgCounts.set(m[1], (pkgCounts.get(m[1]) ?? 0) + 1);
        }
      }
      findings.push({
        analyzer: 'fw-remix-adapter', file: 'app/root.tsx', severity: 'info',
        message: `bridges: @remix-run imports by package: ${[...pkgCounts].map(([k, v]) => `${k} (${v})`).join(', ')} — React Router 7 folds these into react-router/react-router-dom`,
      });
    }
    return findings;
  },
};

const m: Module = {
  id: 'fw-remix-adapter',
  name: 'Remix',
  category: 'fw',
  description:
    'Maps Remix loaders/actions, audits forms, and flags React Router v7 bridge points (json(), unstable_* APIs, @remix-run package imports) in ported route modules.',
  keywords: ['remix', 'loader', 'action', 'forms', 'react-router'],
  features: [
    { id: 'fw-remix-adapter:loaders', name: 'Loaders', description: 'Enumerates loader/clientLoader exports per route module and warns on useLoaderData without a loader export or without typed loaderData.', kind: 'analyzer' },
    { id: 'fw-remix-adapter:actions', name: 'Actions', description: 'Enumerates action/clientAction exports and reports useActionData consumers relying on parent-route delegation.', kind: 'analyzer' },
    { id: 'fw-remix-adapter:forms', name: 'Forms', description: 'Counts <Form> vs native <form> usage and warns when native forms lack action= (losing progressive enhancement).', kind: 'analyzer' },
    { id: 'fw-remix-adapter:bridges', name: 'Bridges', description: 'Flags json() helper usage, unstable_* APIs, and tallies @remix-run/* imports for the React Router v7 migration.', kind: 'analyzer' },
  ],
  register(ctx) {
    try {
      ctx.registerAnalyzer(analyzer);
    } catch {
      ctx.log.warn('fw-remix-adapter: analyzer registration skipped (registry rejected it)');
    }
  },
};

export default m;
