import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { loadConfig } from '../config.js';
import { buildApp } from '../registry.js';
import { createLogger } from '../logger.js';

// dist/test/registry.test.js -> repo root is two levels up
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const config = await loadConfig(repoRoot);
const app = buildApp(config, createLogger('silent'));

test('registry: at least 200 modules', () => {
  assert.ok(app.registry.modules.length >= 200, `expected >=200 modules, got ${app.registry.modules.length}`);
});

test('registry: at least 600 machine-counted features', () => {
  assert.ok(app.registry.features.length >= 600, `expected >=600 features, got ${app.registry.features.length}`);
});

test('registry: zero registry issues', () => {
  assert.deepEqual(app.registry.issues, []);
});

test('registry: module ids unique and kebab-case', () => {
  const ids = app.registry.modules.map((m) => m.module.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const id of ids) assert.match(id, /^[a-z0-9]+(?:-[a-z0-9]+)*$/);
});

test('registry: feature ids globally unique and prefixed by module id', () => {
  const seen = new Set<string>();
  for (const view of app.registry.features) {
    assert.ok(!seen.has(view.feature.id), `duplicate feature id ${view.feature.id}`);
    seen.add(view.feature.id);
    assert.ok(view.feature.id.startsWith(view.moduleId + ':'), `${view.feature.id} not prefixed by ${view.moduleId}`);
  }
});

test('registry: every category populated', () => {
  const empty = app.registry.categories.filter((c) => c.count === 0).map((c) => c.name);
  assert.deepEqual(empty, [], `empty categories: ${empty.join(',')}`);
});

test('registry: plugin extension points are wired', () => {
  assert.ok(app.plugins.codecs.length >= 10);
  assert.ok(app.plugins.checks.length >= 20);
  assert.ok(app.plugins.corpora.length >= 40);
  assert.ok(app.plugins.diffRules.length >= 8);
  assert.ok(app.plugins.reporters.length >= 5);
  assert.ok(app.plugins.portTransforms.length >= 10);
  assert.ok(app.plugins.runtimes.length >= 3);
  assert.ok(app.plugins.commands.length >= 40);
  assert.ok(app.plugins.analyzers.length >= 5);
});

test('registry: every module registers without throwing', () => {
  // buildApp already called register() on all modules; issues would carry failures.
  assert.equal(app.registry.issues.filter((i) => i.includes('register() threw')).length, 0);
});
