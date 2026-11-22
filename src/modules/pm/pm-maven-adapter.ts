import { promises as fsp } from 'node:fs';
import path from 'node:path';
import type { Analyzer, AnalyzeContext, CommandSpec, Finding, Module } from '../../types.js';

/**
 * pm-maven-adapter — `ta maven` parses pom.xml with tag-extraction regexes
 * (properties, dependencies, plugins, parent), pins the JDK from
 * java.version/maven.compiler.* properties, bridges exec-maven-plugin and
 * surefire into mvn command plans, and records .ta/pm-maven.json.
 */

async function readText(file: string): Promise<string | null> {
  try { return await fsp.readFile(file, 'utf8'); } catch { return null; }
}

function tag(xml: string, name: string): string | null {
  const m = new RegExp(`<${name}>([^<]*)</${name}>`).exec(xml);
  return m ? (m[1] ?? '').trim() : null;
}

function blocks(xml: string, name: string): string[] {
  const out: string[] = [];
  const re = new RegExp(`<${name}>([\\s\\S]*?)</${name}>`, 'g');
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml)) !== null) out.push(m[1] ?? '');
  return out;
}

interface PomFacts {
  artifact: { groupId: string | null; artifactId: string | null; version: string | null; packaging: string | null };
  parent: { groupId: string | null; artifactId: string | null; version: string | null } | null;
  properties: Record<string, string>;
  dependencies: { groupId: string; artifactId: string; version: string | null; scope: string | null }[];
  plugins: { groupId: string | null; artifactId: string | null }[];
  execMainClass: string | null;
  jdkPin: string | null;
  plans: string[];
}

function parsePom(xml: string): PomFacts {
  const properties: Record<string, string> = {};
  for (const propBlock of blocks(xml, 'properties')) {
    const re = /<([a-zA-Z0-9._-]+)>([^<]*)<\/\1>/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(propBlock)) !== null) properties[m[1] ?? ''] = (m[2] ?? '').trim();
  }
  const dependencies = blocks(xml, 'dependency').map((b) => ({
    groupId: tag(b, 'groupId') ?? '',
    artifactId: tag(b, 'artifactId') ?? '',
    version: tag(b, 'version'),
    scope: tag(b, 'scope'),
  }));
  const plugins = blocks(xml, 'plugin').map((b) => ({ groupId: tag(b, 'groupId'), artifactId: tag(b, 'artifactId') }));
  const execPlugin = plugins.find((p) => p.artifactId === 'exec-maven-plugin');
  const execMainClass = execPlugin === undefined ? null : tag(xml, 'mainClass');
  const hasSurefire = plugins.some((p) => p.artifactId === 'surefire-maven-plugin' || p.artifactId === 'maven-surefire-plugin');
  const jdkPin = properties['java.version'] ?? properties['maven.compiler.release'] ?? properties['maven.compiler.source'] ?? null;
  const plans: string[] = [];
  if (execPlugin !== undefined) plans.push(`mvn -q compile exec:java -Dexec.mainClass=${execMainClass ?? '<unset -- configure <mainClass> in the plugin>'}`);
  if (hasSurefire || plugins.length === 0) plans.push('mvn test');
  const parentBlock = blocks(xml, 'parent')[0] ?? null;
  return {
    artifact: { groupId: tag(xml, 'groupId'), artifactId: tag(xml, 'artifactId'), version: tag(xml, 'version'), packaging: tag(xml, 'packaging') ?? 'jar' },
    parent: parentBlock === null ? null : { groupId: tag(parentBlock, 'groupId'), artifactId: tag(parentBlock, 'artifactId'), version: tag(parentBlock, 'version') },
    properties, dependencies, plugins, execMainClass, jdkPin, plans,
  };
}

async function collectPomFacts(root: string): Promise<PomFacts | null> {
  const xml = await readText(path.join(root, 'pom.xml'));
  return xml === null ? null : parsePom(xml);
}

const mavenCommand: CommandSpec = {
  name: 'maven',
  summary: 'jvm-side recording: pom.xml parse, exec bridge, JDK pin.',
  usage: 'ta maven [--json]',
  description: 'Parses pom.xml (properties, dependencies, plugins, parent), pins the JDK from java.version/maven.compiler.* properties, bridges exec-maven-plugin and surefire into mvn plans, and records the jvm side to .ta/pm-maven.json.',
  run: async (args, ctx) => {
    const facts = await collectPomFacts(ctx.config.root);
    if (facts === null) {
      ctx.log.error('no readable pom.xml at the project root — nothing to record');
      return 2;
    }
    const record = { tool: 'maven', ...facts, generatedAt: new Date().toISOString() };
    await fsp.mkdir(ctx.config.artifactsDir, { recursive: true });
    const outPath = path.join(ctx.config.artifactsDir, 'pm-maven.json');
    await fsp.writeFile(outPath, JSON.stringify(record, null, 2) + '\n', 'utf8');
    if (args.flags.json === true) { process.stdout.write(JSON.stringify(record, null, 2) + '\n'); return 0; }
    ctx.log.table([
      { metric: 'artifact', value: `${facts.artifact.groupId ?? ''}:${facts.artifact.artifactId ?? ''}:${facts.artifact.version ?? ''}` },
      { metric: 'packaging / parent', value: `${facts.artifact.packaging} / ${facts.parent ? `${facts.parent.groupId}:${facts.parent.artifactId}` : 'none'}` },
      { metric: 'dependencies / plugins', value: `${facts.dependencies.length} / ${facts.plugins.length}` },
      { metric: 'JDK pin', value: facts.jdkPin ?? 'none' },
      { metric: 'properties', value: Object.keys(facts.properties).length },
    ]);
    for (const plan of facts.plans) ctx.log.info(`exec bridge: ${plan}`);
    for (const dep of facts.dependencies.slice(0, 8)) ctx.log.info(`dep ${dep.groupId}:${dep.artifactId}${dep.version ? `:${dep.version}` : ''}${dep.scope ? ` (${dep.scope})` : ''}`);
    ctx.log.info(`recorded jvm-side bridge to ${outPath}`);
    return 0;
  },
};

const mavenAnalyzer: Analyzer = {
  id: 'pm-maven-adapter',
  name: 'maven adapter',
  description: 'Findings on the pom.xml artifact shape, JDK pins, dependency snapshots, and exec plugin configuration.',
  async analyze(ctx: AnalyzeContext): Promise<Finding[]> {
    const facts = await collectPomFacts(ctx.projectRoot);
    if (facts === null) {
      return [{ analyzer: 'pm-maven-adapter', file: 'pom.xml', message: 'no pom.xml — nothing jvm-side to audit', severity: 'info' }];
    }
    const findings: Finding[] = [
      { analyzer: 'pm-maven-adapter', file: 'pom.xml', message: `${facts.artifact.groupId ?? ''}:${facts.artifact.artifactId ?? ''}:${facts.artifact.version ?? ''} (${facts.artifact.packaging}) — ${facts.dependencies.length} dependencies, ${facts.plugins.length} plugins, ${Object.keys(facts.properties).length} properties${facts.parent ? `, parent ${facts.parent.groupId}:${facts.parent.artifactId}` : ''}`, severity: 'info' },
    ];
    if (facts.jdkPin === null) {
      findings.push({ analyzer: 'pm-maven-adapter', file: 'pom.xml', message: 'no JDK pin (java.version / maven.compiler.release / maven.compiler.source) — builds float with the local JDK', severity: 'warn' });
    } else {
      findings.push({ analyzer: 'pm-maven-adapter', file: 'pom.xml', message: `JDK pinned via properties to ${facts.jdkPin}`, severity: 'info' });
    }
    const snapshots = facts.dependencies.filter((d) => (d.version ?? '').includes('-SNAPSHOT'));
    if (snapshots.length > 0) {
      findings.push({ analyzer: 'pm-maven-adapter', file: 'pom.xml', message: `${snapshots.length} SNAPSHOT dependency(ies) (${snapshots.slice(0, 5).map((d) => `${d.artifactId}:${d.version}`).join(', ')}) — builds are not reproducible`, severity: 'warn' });
    }
    const execDeclared = facts.plans.some((p) => p.includes('exec:java'));
    if (execDeclared && facts.execMainClass === null) {
      findings.push({ analyzer: 'pm-maven-adapter', file: 'pom.xml', message: 'exec-maven-plugin declared without a <mainClass> configuration — exec:java needs -Dexec.mainClass', severity: 'warn' });
    }
    if (facts.plans.length === 0) {
      findings.push({ analyzer: 'pm-maven-adapter', file: 'pom.xml', message: 'neither surefire nor exec-maven-plugin is configured — no mvn test/exec bridge applies', severity: 'info' });
    }
    return findings;
  },
};

const m: Module = {
  id: 'pm-maven-adapter',
  name: 'maven',
  category: 'pm',
  description: 'Parses pom.xml (properties, dependencies, plugins, parent), pins the JDK, bridges exec-maven-plugin/surefire into mvn plans, and records the jvm side via `ta maven` and `ta analyze`.',
  keywords: ['maven', 'pom', 'jvm', 'exec-plugin', 'jdk'],
  features: [
    { id: 'pm-maven-adapter:pom-parse', name: 'Pom parse', description: 'Regex-extracts the artifact/parent coordinates, properties, dependency blocks, and plugin declarations from pom.xml without an XML dependency.', kind: 'adapter' },
    { id: 'pm-maven-adapter:exec-bridge', name: 'Exec bridge', description: 'Bridges exec-maven-plugin (with its mainClass) and surefire into concrete mvn command plans (exec:java / mvn test).', kind: 'adapter' },
    { id: 'pm-maven-adapter:jdk-pin', name: 'JDK pin', description: 'Resolves the JDK pin from java.version / maven.compiler.release / maven.compiler.source properties and warns when builds float.', kind: 'policy' },
    { id: 'pm-maven-adapter:record-bridge', name: 'Record bridge', description: 'Writes the .ta/pm-maven.json artifact (coordinates, pins, dependencies, plans) so the pipeline can consume the jvm side.', kind: 'generator' },
  ],
  register(ctx) {
    ctx.registerCommand(mavenCommand);
    ctx.registerAnalyzer(mavenAnalyzer);
  },
};

export default m;
