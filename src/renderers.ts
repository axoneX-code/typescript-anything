/**
 * renderers.ts -- the 13 verification report renderers.
 *
 * Every renderer is a pure (doc) => string builder: no fs, no console, no
 * randomness. Machine formats (json/jsonl/sarif/junit/csv/speedscope/
 * chrome-trace) stay strictly valid; human formats (term/text/markdown/html/
 * mermaid/dot) share the defensive accessors below so a half-built doc with
 * null optionals never throws.
 */

import type { Renderer, ReportDoc } from "./contracts.js";
import { ANSI, VERSION, bar, c, csvCell, ellipsis, escapeHtml, escapeXml, fmtPct, fmtX, mdEscape, table, term } from "./util.js";

type PortRow = ReportDoc["ports"][number];
type BenchRow = NonNullable<PortRow["bench"]>;

// ---------------------------------------------------------------------------
// Defensive accessors (every optional field may be null/undefined)
// ---------------------------------------------------------------------------

function docOf(doc: ReportDoc): ReportDoc {
  return doc || ({} as ReportDoc);
}

function str(v: unknown, fallback = ""): string {
  return typeof v === "string" ? v : fallback;
}

function or0(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) ? v : 0;
}

function orNaN(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) ? v : NaN;
}

function numStr(v: unknown): string {
  return typeof v === "number" && Number.isFinite(v) ? String(v) : "";
}

function arr<T>(v: T[] | null | undefined): T[] {
  return Array.isArray(v) ? (v as T[]) : [];
}

function geoMean(values: number[]): number {
  const vs = values.filter((v) => Number.isFinite(v) && v > 0);
  if (vs.length === 0) return NaN;
  return Math.exp(vs.reduce((a, v) => a + Math.log(v), 0) / vs.length);
}

function gatePassedOf(p: PortRow): boolean | null {
  const g = p.gate ?? null;
  return g === null ? null : g.passed === true;
}

// ---------------------------------------------------------------------------
// 1 + 2. Terminal and plain text (shared body, color switch)
// ---------------------------------------------------------------------------

function renderTermView(doc: ReportDoc, color: boolean): string {
  const d = docOf(doc);
  const identity = (s: string): string => s;
  const ok = color ? term.ok : identity;
  const bad = color ? term.err : identity;
  const warn = color ? term.warn : identity;
  const dim = color ? term.dim : identity;
  const bold = color ? term.bold : identity;
  const hint = (s: string): string => (color ? c(ANSI.cyan, s) : s);
  const ports = arr(d.ports);
  const L: string[] = [];
  L.push(bold(str(d.tool, "typescript-anything") + " " + str(d.version, VERSION)) + dim(" -- " + str(d.generatedAt) + " -- " + str(d.command)));
  L.push("");
  for (const p of ports) {
    const gate = p.gate ?? null;
    const diff = p.diff ?? null;
    const bench = p.bench ?? null;
    const gp = gatePassedOf(p);
    const bits: string[] = [bold(str(p.port, "?"))];
    if (str(p.lang) !== "") bits.push(dim("[" + str(p.lang) + "]"));
    bits.push(p.enabled === true ? ok("enabled") : dim("disabled"));
    const canary = orNaN(p.canaryPct);
    if (canary > 0 && canary < 100) bits.push("canary " + numStr(canary) + "%");
    if (canary >= 100) bits.push(dim("canary 100%"));
    bits.push(gp === null ? dim("gate n/a") : gp ? ok("PASS") : bad("FAIL"));
    L.push(bits.join("  "));
    if (diff === null) {
      L.push(dim("  diff not run"));
    } else {
      const total = or0(diff.total);
      const passed = or0(diff.passed);
      const extras: string[] = [];
      if (or0(diff.missing) > 0) extras.push("missing " + or0(diff.missing));
      if (or0(diff.staleKnown) > 0) extras.push("stale " + or0(diff.staleKnown));
      if (diff.stalled === true) extras.push("stalled");
      L.push("  diff " + passed + "/" + total + " matched " + bar(passed, total) + (extras.length > 0 ? " (" + extras.join(", ") + ")" : ""));
    }
    if (bench !== null) {
      const rows: (string | number)[][] = [["fn", "orig ns", "port ns", "speedup"]];
      for (const r of arr(bench.fns)) {
        rows.push([str(r.fn, "?"), or0(r.origNs) + " ns", or0(r.portNs) + " ns", fmtX(orNaN(r.speedup))]);
      }
      if (rows.length > 1) {
        L.push(dim("  bench"));
        for (const line of table(rows, { header: true }).split("\n")) L.push("  " + line);
      }
      L.push("  geo speedup " + fmtX(orNaN(bench.geoSpeedup)));
    }
    if (gate !== null) {
      const failed = arr(gate.failed);
      const warned = arr(gate.warned);
      if (failed.length > 0) L.push(bad("  gate failed: " + failed.join(", ")));
      if (warned.length > 0) L.push(warn("  gate warned: " + warned.join(", ")));
    }
    if (p.evidenceCount !== undefined || p.unknowns !== undefined) {
      L.push(dim("  evidence " + or0(p.evidenceCount) + ", unknowns " + or0(p.unknowns)));
    }
    const errText = str(p.lastError);
    if (errText !== "") L.push(bad("  last error: " + ellipsis(errText, 120)));
    L.push("");
  }
  const verified = ports.filter((p) => p.enabled === true && gatePassedOf(p) === true).length;
  const geo = geoMean(ports.map((p) => (p.bench ? orNaN(p.bench.geoSpeedup) : NaN)));
  L.push(bold("ports " + ports.length) + " -- " + ok("verified " + verified) + " -- " + hint("geomean speedup " + fmtX(geo)));
  return L.join("\n") + "\n";
}

// ---------------------------------------------------------------------------
// 3. JSON
// ---------------------------------------------------------------------------

function renderJson(doc: ReportDoc): string {
  return JSON.stringify(doc, null, 2) + "\n";
}

// ---------------------------------------------------------------------------
// 4. JSON lines
// ---------------------------------------------------------------------------

function renderJsonl(doc: ReportDoc): string {
  const lines = arr(docOf(doc).ports).map((p) =>
    JSON.stringify({
      port: str(p.port),
      functions: arr(p.functions).length,
      recorded: p.recorded ?? null,
      diff_passed: p.diff ? or0(p.diff.passed) : null,
      diff_total: p.diff ? or0(p.diff.total) : null,
      geo_speedup: p.bench ? orNaN(p.bench.geoSpeedup) : null,
      enabled: p.enabled === true,
      canary_pct: p.canaryPct ?? null,
      gate_passed: p.gate ? p.gate.passed === true : null,
    })
  );
  return lines.length > 0 ? lines.join("\n") + "\n" : "";
}

// ---------------------------------------------------------------------------
// 5. Markdown
// ---------------------------------------------------------------------------

function renderMarkdown(doc: ReportDoc): string {
  const d = docOf(doc);
  const md = (s: string): string => mdEscape(s);
  const ports = arr(d.ports);
  const L: string[] = [];
  L.push("# " + md(str(d.tool, "typescript-anything")) + " verification report");
  L.push("");
  L.push("- version: " + md(str(d.version, VERSION)));
  L.push("- generated: " + md(str(d.generatedAt)));
  L.push("- command: " + md(str(d.command)));
  L.push("- cwd: " + md(str(d.cwd)));
  L.push("");
  L.push("## Ports");
  L.push("");
  L.push("| port | fns | cases | diff | speedup | enabled |");
  L.push("| --- | --- | --- | --- | --- | --- |");
  for (const p of ports) {
    const diff = p.diff ?? null;
    L.push(
      "| " + md(str(p.port)) + " | " + arr(p.functions).length + " | " + numStr(p.recorded) + " | " +
      (diff === null ? "" : or0(diff.passed) + "/" + or0(diff.total)) + " | " +
      (p.bench ? fmtX(orNaN(p.bench.geoSpeedup)) : "") + " | " + (p.enabled === true ? "yes" : "no") + " |"
    );
  }
  L.push("");
  for (const p of ports) {
    L.push("## " + md(str(p.port)));
    L.push("");
    if (str(p.lang) !== "") L.push("- lang: " + md(str(p.lang)));
    if (str(p.module) !== "") L.push("- module: " + md(str(p.module)));
    const fns = arr(p.functions);
    L.push("- functions: " + (fns.length === 0 ? "none" : fns.map((f) => "`" + md(str(f)) + "`").join(", ")));
    const diff = p.diff ?? null;
    L.push("- diff: " + (diff === null ? "not run" : or0(diff.passed) + "/" + or0(diff.total) + " matched"));
    if (p.bench) {
      const bench = p.bench;
      L.push("- speedup: " + fmtX(orNaN(bench.geoSpeedup)) + " (geomean, " + or0(bench.samples) + " samples)");
      const rows = arr(bench.fns);
      if (rows.length > 0) {
        L.push("");
        L.push("| fn | orig | port | speedup |");
        L.push("| --- | --- | --- | --- |");
        for (const r of rows) {
          L.push("| " + md(str(r.fn)) + " | " + or0(r.origNs) + " ns | " + or0(r.portNs) + " ns | " + fmtX(orNaN(r.speedup)) + " |");
        }
        L.push("");
      }
    }
    const gp = gatePassedOf(p);
    L.push("- gate: " + (gp === null ? "not run" : gp ? "PASS" : "FAIL"));
    const gate = p.gate ?? null;
    if (gate !== null) {
      const failed = arr(gate.failed);
      if (failed.length > 0) {
        L.push("");
        L.push("Gate failures:");
        for (const id of failed) L.push("- `" + md(id) + "`");
      }
      const warned = arr(gate.warned);
      if (warned.length > 0) {
        L.push("");
        L.push("Gate warnings:");
        for (const id of warned) L.push("- `" + md(id) + "`");
      }
    }
    if (p.evidenceCount !== undefined || p.unknowns !== undefined) {
      L.push("- evidence: " + or0(p.evidenceCount) + " records, " + or0(p.unknowns) + " unknowns");
    }
    const errText = str(p.lastError);
    if (errText !== "") L.push("- last error: " + md(ellipsis(errText, 120)));
    L.push("");
  }
  const audit = arr(d.audit);
  if (audit.length > 0) {
    L.push("## Audit tail");
    L.push("");
    L.push("| ts | actor | action | target | hash |");
    L.push("| --- | --- | --- | --- | --- |");
    for (const a of audit.slice(-10)) {
      L.push("| " + md(str(a.ts)) + " | " + md(str(a.actor)) + " | " + md(str(a.action)) + " | " + md(str(a.target)) + " | " + md(str(a.hash).slice(0, 12)) + " |");
    }
    L.push("");
  }
  const doctor = arr(d.doctor);
  if (doctor.length > 0) {
    const badChecks = doctor.filter((dc) => dc && dc.status !== "pass");
    L.push("## Doctor");
    L.push("");
    if (badChecks.length === 0) {
      L.push("All doctor checks passed.");
    } else {
      for (const dc of badChecks) L.push("- **" + md(str(dc.name)) + "** (" + md(str(dc.status)) + "): " + md(str(dc.message)));
    }
    L.push("");
  }
  return L.join("\n") + "\n";
}

// ---------------------------------------------------------------------------
// 6. HTML (single file, inline style + inline svg, no external assets)
// ---------------------------------------------------------------------------

function renderHtml(doc: ReportDoc): string {
  const d = docOf(doc);
  const e = escapeHtml;
  const ports = arr(d.ports);
  const rowsHtml = ports.map((p) => {
    const diff = p.diff ?? null;
    const bench = p.bench ?? null;
    const gp = gatePassedOf(p);
    const gateCell = gp === null ? '<span class="dim">n/a</span>' : gp ? '<span class="pass">PASS</span>' : '<span class="fail">FAIL</span>';
    return (
      "<tr><td>" + e(str(p.port)) + "</td><td class=\"num\">" + arr(p.functions).length + "</td><td class=\"num\">" + numStr(p.recorded) +
      "</td><td class=\"num\">" + (diff === null ? "n/a" : or0(diff.passed) + "/" + or0(diff.total)) +
      "</td><td class=\"num\">" + (bench === null ? "n/a" : fmtX(orNaN(bench.geoSpeedup))) +
      "</td><td>" + gateCell + "</td><td>" + (p.enabled === true ? "yes" : "no") + "</td></tr>"
    );
  });
  const speedups = ports.map((p) => (p.bench ? orNaN(p.bench.geoSpeedup) : NaN));
  const maxSpeed = Math.max(0, ...speedups.filter((v) => Number.isFinite(v) && v > 0));
  const scale = maxSpeed > 0 ? maxSpeed : 1;
  const H = ports.length === 0 ? 24 : 10 + ports.length * 26;
  const svg: string[] = [
    '<svg width="800" height="' + H + '" viewBox="0 0 800 ' + H + '" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="speedup per port">',
  ];
  if (ports.length === 0) svg.push('<text x="0" y="16" font-size="12" fill="#666">no ports</text>');
  ports.forEach((p, i) => {
    const y = 10 + i * 26;
    const v = p.bench ? orNaN(p.bench.geoSpeedup) : NaN;
    const w = Number.isFinite(v) && v > 0 ? Math.min(560, (v / scale) * 560) : 0;
    const gp = gatePassedOf(p);
    const fill = gp === null ? "#666" : gp ? "#0a7f3c" : "#b00020";
    svg.push('<text x="0" y="' + (y + 12) + '" font-size="12" fill="#222">' + e(ellipsis(str(p.port), 16)) + "</text>");
    svg.push('<rect x="115" y="' + y + '" width="' + w.toFixed(1) + '" height="16" fill="' + fill + '"/>');
    svg.push('<text x="' + (115 + w + 6).toFixed(1) + '" y="' + (y + 12) + '" font-size="12" fill="#222">' + e(fmtX(v)) + "</text>");
  });
  svg.push("</svg>");
  const L: string[] = [];
  L.push("<!DOCTYPE html>");
  L.push('<html lang="en">');
  L.push("<head>");
  L.push('<meta charset="utf-8">');
  L.push("<title>" + e(str(d.tool, "typescript-anything")) + " report</title>");
  L.push("<style>");
  L.push("body{font-family:system-ui,-apple-system,Segoe UI,sans-serif;max-width:960px;margin:0 auto;padding:24px;color:#222;}");
  L.push("h1{font-size:22px;margin:0;}h2{font-size:17px;margin:28px 0 4px;}");
  L.push("table{border-collapse:collapse;width:100%;margin:12px 0;}");
  L.push("th,td{border:1px solid #ddd;padding:6px 10px;text-align:left;font-size:14px;}");
  L.push("th{background:#f6f6f6;}");
  L.push(".num,.mono{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;}");
  L.push(".pass{color:#0a7f3c;font-weight:600;}.fail{color:#b00020;font-weight:600;}.dim{color:#888;}");
  L.push("svg{max-width:100%;height:auto;}");
  L.push("</style>");
  L.push("</head>");
  L.push("<body>");
  L.push("<h1>" + e(str(d.tool, "typescript-anything")) + " " + e(str(d.version, VERSION)) + "</h1>");
  L.push('<p class="dim">generated ' + e(str(d.generatedAt)) + ' -- command <span class="mono">' + e(str(d.command)) + "</span> -- cwd " + e(str(d.cwd)) + "</p>");
  L.push("<h2>Ports</h2>");
  L.push("<table><thead><tr><th>port</th><th>fns</th><th>cases</th><th>diff</th><th>speedup</th><th>gate</th><th>enabled</th></tr></thead><tbody>");
  if (ports.length === 0) L.push('<tr><td colspan="7" class="dim">no ports</td></tr>');
  for (const r of rowsHtml) L.push(r);
  L.push("</tbody></table>");
  L.push("<h2>Speedup by port</h2>");
  for (const s of svg) L.push(s);
  L.push("</body>");
  L.push("</html>");
  return L.join("\n") + "\n";
}

// ---------------------------------------------------------------------------
// 7. SARIF 2.1.0
// ---------------------------------------------------------------------------

function renderSarif(doc: ReportDoc): string {
  const d = docOf(doc);
  const rules: { id: string; shortDescription: { text: string } }[] = [];
  const ruleIndex = new Map<string, number>();
  const rule = (id: string, text: string): number => {
    const found = ruleIndex.get(id);
    if (found !== undefined) return found;
    rules.push({ id: id, shortDescription: { text: text } });
    ruleIndex.set(id, rules.length - 1);
    return rules.length - 1;
  };
  rule("diff", "record/replay equality between original and port");
  rule("bench", "port performance compared against the original benchmark");
  rule("known-diffs", "stale known-diff exceptions recorded for a port");
  rule("doctor", "environment doctor check failed");
  const results: {
    ruleId: string;
    ruleIndex: number;
    level: "error" | "warning";
    message: { text: string };
    locations: { logicalLocations: { fullyQualifiedName: string }[] }[];
  }[] = [];
  for (const p of arr(d.ports)) {
    const name = str(p.port);
    const loc = [{ logicalLocations: [{ fullyQualifiedName: name }] }];
    const gate = p.gate ?? null;
    if (gate !== null) {
      for (const id of arr(gate.failed)) {
        results.push({ ruleId: id, ruleIndex: rule(id, "gate rule failed: " + id), level: "error", message: { text: 'gate rule "' + id + '" failed for port "' + name + '"' }, locations: loc });
      }
      for (const id of arr(gate.warned)) {
        results.push({ ruleId: id, ruleIndex: rule(id, "gate rule warning: " + id), level: "warning", message: { text: 'gate rule "' + id + '" warned for port "' + name + '"' }, locations: loc });
      }
    }
    const diff = p.diff ?? null;
    if (diff !== null && or0(diff.staleKnown) > 0) {
      results.push({ ruleId: "known-diffs", ruleIndex: rule("known-diffs", "stale known-diff exceptions recorded for a port"), level: "warning", message: { text: or0(diff.staleKnown) + ' stale known-diff entries for port "' + name + '"' }, locations: loc });
    }
  }
  for (const dc of arr(d.doctor)) {
    if (dc && dc.status === "fail") {
      results.push({ ruleId: "doctor", ruleIndex: rule("doctor", "environment doctor check failed"), level: "error", message: { text: 'doctor check "' + str(dc.name) + '" failed: ' + str(dc.message) }, locations: [{ logicalLocations: [{ fullyQualifiedName: "environment" }] }] });
    }
  }
  const sarif = {
    $schema: "https://raw.githubusercontent.com/oasis-tcs/sarif-spec/master/Schemata/sarif-schema-2.1.0.json",
    version: "2.1.0",
    runs: [{ tool: { driver: { name: str(d.tool, "typescript-anything"), version: str(d.version, VERSION), rules: rules } }, results: results }],
  };
  return JSON.stringify(sarif, null, 2) + "\n";
}

// ---------------------------------------------------------------------------
// 8. JUnit XML
// ---------------------------------------------------------------------------

function renderJUnit(doc: ReportDoc): string {
  const d = docOf(doc);
  const cases: { name: string; failure?: string }[] = [];
  let failures = 0;
  for (const p of arr(d.ports)) {
    const gate = p.gate ?? null;
    if (gate === null) continue;
    const failed = arr(gate.failed);
    const warned = arr(gate.warned);
    for (const id of failed) {
      cases.push({ name: str(p.port) + ":" + id, failure: "gate rule " + id + " failed" });
      failures++;
    }
    for (const id of warned) cases.push({ name: str(p.port) + ":" + id });
    if (failed.length === 0 && warned.length === 0) cases.push({ name: str(p.port) + ":gate" });
  }
  for (const dc of arr(d.doctor)) {
    const cname = "doctor:" + str(dc && dc.id, "check");
    if (dc && dc.status === "fail") {
      cases.push({ name: cname, failure: str(dc.name) + ": " + str(dc.message) });
      failures++;
    } else {
      cases.push({ name: cname });
    }
  }
  const totalMs = arr(d.stages).reduce((a, st) => a + or0(st.ms), 0);
  const time = (totalMs / 1000).toFixed(3);
  const L: string[] = ['<?xml version="1.0" encoding="UTF-8"?>'];
  L.push('<testsuites tests="' + cases.length + '" failures="' + failures + '" time="' + time + '">');
  L.push('  <testsuite name="typescript-anything" tests="' + cases.length + '" failures="' + failures + '" time="' + time + '">');
  for (const tc of cases) {
    if (tc.failure !== undefined) {
      L.push('    <testcase name="' + escapeXml(tc.name) + '" classname="typescript-anything" time="0">');
      L.push('      <failure message="' + escapeXml(tc.failure) + '"/>');
      L.push("    </testcase>");
    } else {
      L.push('    <testcase name="' + escapeXml(tc.name) + '" classname="typescript-anything" time="0"/>');
    }
  }
  L.push("  </testsuite>");
  L.push("</testsuites>");
  return L.join("\n") + "\n";
}

// ---------------------------------------------------------------------------
// 9. CSV
// ---------------------------------------------------------------------------

function renderCsv(doc: ReportDoc): string {
  const d = docOf(doc);
  const rows: string[] = ["port,functions,recorded,diff_passed,diff_total,geo_speedup,enabled,canary_pct,gate_passed,gate_failed,gate_warned,evidence,unknowns"];
  for (const p of arr(d.ports)) {
    const gate = p.gate ?? null;
    const cells: (string | number)[] = [
      str(p.port),
      arr(p.functions).length,
      numStr(p.recorded),
      p.diff ? or0(p.diff.passed) : "",
      p.diff ? or0(p.diff.total) : "",
      p.bench ? numStr(orNaN(p.bench.geoSpeedup)) : "",
      p.enabled === true ? "true" : "false",
      numStr(p.canaryPct),
      gate === null ? "" : gate.passed === true ? "true" : "false",
      gate === null ? "" : arr(gate.failed).length,
      gate === null ? "" : arr(gate.warned).length,
      numStr(p.evidenceCount),
      numStr(p.unknowns),
    ];
    rows.push(cells.map(csvCell).join(","));
  }
  return rows.join("\n") + "\n";
}

// ---------------------------------------------------------------------------
// 10. Mermaid
// ---------------------------------------------------------------------------

function mmdSafe(s: string): string {
  return s.replace(/["'`{}<>:;|()[\]]/g, " ").replace(/\s+/g, " ").trim();
}

function renderMermaid(doc: ReportDoc): string {
  const d = docOf(doc);
  const ports = arr(d.ports);
  const L: string[] = [];
  L.push("flowchart TD");
  L.push('  Init["Init"] --> Analyze["Analyze"]');
  L.push('  Analyze["Analyze"] --> Bridge["Bridge"]');
  L.push('  Bridge["Bridge"] --> Record["Record"]');
  L.push('  Record["Record"] --> Port["Port"]');
  L.push('  Port["Port"] --> Diff["Diff"]');
  L.push('  Diff["Diff"] --> Gate{gate}');
  L.push('  Gate --> Enable["Enable"]');
  L.push('  Gate -- fail --> Fix["Fix"]');
  L.push("  Fix --> Port");
  L.push('  Enable --> Bench["Bench"]');
  L.push('  Bench --> Report["Report"]');
  L.push("");
  ports.forEach((p, i) => {
    const id = "P" + i;
    const name = mmdSafe(str(p.port, "port" + i)) || "port" + i;
    const diff = p.diff ?? null;
    const diffLabel = diff === null ? "diff not run" : "diff " + or0(diff.passed) + "/" + or0(diff.total);
    const speedLabel = "speedup " + (p.bench ? fmtX(orNaN(p.bench.geoSpeedup)) : "n/a");
    L.push('  subgraph ' + id + '["' + name + '"]');
    L.push("    " + id + 'D["' + diffLabel + '"]');
    L.push("    " + id + 'S["' + speedLabel + '"]');
    L.push("  end");
    L.push("  Port -.-> " + id);
  });
  L.push("");
  L.push("```mermaid");
  const stages = arr(d.stages);
  if (stages.length > 0) {
    L.push("timeline");
    L.push("  title Pipeline stage timings");
    for (const st of stages) {
      L.push("  " + (mmdSafe(str(st.stage, "stage")) || "stage") + " : " + or0(st.ms).toFixed(1) + " ms" + (st.ok === false ? " failed" : ""));
    }
  } else {
    L.push("mindmap");
    L.push("  root((typescript-anything))");
    L.push("    ports");
    if (ports.length === 0) {
      L.push("      none");
    } else {
      for (const p of ports) {
        L.push("      " + (mmdSafe(str(p.port)) || "port"));
        const diff = p.diff ?? null;
        if (diff !== null) L.push("        diff " + or0(diff.passed) + "/" + or0(diff.total));
        if (p.bench) L.push("        speedup " + fmtX(orNaN(p.bench.geoSpeedup)));
      }
    }
  }
  L.push("```");
  return L.join("\n") + "\n";
}

// ---------------------------------------------------------------------------
// 11. GraphViz dot
// ---------------------------------------------------------------------------

function dotQ(s: string): string {
  return '"' + s.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/[\r\n]+/g, " ") + '"';
}

function renderDot(doc: ReportDoc): string {
  const d = docOf(doc);
  const ports = arr(d.ports);
  const L: string[] = ['digraph "typescript-anything" {', "  rankdir=LR;", "  node [shape=box];"];
  ports.forEach((p, i) => {
    const name = str(p.port, "port" + i);
    const mod = str(p.module, name);
    const lang = str(p.lang);
    L.push('  "mod' + i + '" [shape=box, label=' + dotQ(lang !== "" ? mod + " (" + lang + ")" : mod) + "];");
  });
  ports.forEach((p, i) => {
    const name = str(p.port, "port" + i);
    const diff = p.diff ?? null;
    const gate = p.gate ?? null;
    const diffLabel = diff === null ? "n/a" : or0(diff.passed) + "/" + or0(diff.total);
    const benchLabel = p.bench ? fmtX(orNaN(p.bench.geoSpeedup)) : "n/a";
    const gateLabel = gate === null ? "n/a" : gate.passed === true ? "PASS" : "FAIL";
    L.push('  subgraph "cluster_' + i + '" {');
    L.push("    label=" + dotQ(name) + ";");
    L.push('    "port' + i + '" [shape=ellipse, label=' + dotQ(name) + "];");
    L.push('    "res' + i + '_diff" [shape=box, label="diff"];');
    L.push('    "res' + i + '_bench" [shape=box, label="bench"];');
    L.push('    "res' + i + '_gate" [shape=box, label="gate"];');
    L.push('    "mod' + i + '" -> "port' + i + '";');
    L.push('    "port' + i + '" -> "res' + i + '_diff" [label=' + dotQ(diffLabel) + "];");
    L.push('    "port' + i + '" -> "res' + i + '_bench" [label=' + dotQ(benchLabel) + "];");
    L.push('    "port' + i + '" -> "res' + i + '_gate" [label=' + dotQ(gateLabel) + "];");
    L.push("  }");
  });
  L.push("}");
  return L.join("\n") + "\n";
}

// ---------------------------------------------------------------------------
// 12. Speedscope
// ---------------------------------------------------------------------------

function renderSpeedscope(doc: ReportDoc): string {
  const d = docOf(doc);
  const benchPorts: { port: string; bench: BenchRow }[] = [];
  for (const p of arr(d.ports)) {
    const b = p.bench ?? null;
    if (b !== null) benchPorts.push({ port: str(p.port), bench: b });
  }
  const multi = benchPorts.length > 1;
  const frameName = (port: string, fn: string, side: string): string => (multi ? port + "/" + fn + " (" + side + ")" : fn + " (" + side + ")");
  const frames: { name: string }[] = [];
  const profiles: {
    type: "evented";
    name: string;
    unit: string;
    startValue: number;
    endValue: number;
    events: { at: number; type: "O" | "C"; frame: number }[];
  }[] = [];
  for (const bp of benchPorts) {
    const fns = arr(bp.bench.fns);
    if (fns.length === 0) continue;
    const events: { at: number; type: "O" | "C"; frame: number }[] = [];
    let t = 0;
    for (const r of fns) {
      const origNs = Math.max(0, or0(r.origNs));
      const portNs = Math.max(0, or0(r.portNs));
      const fo = frames.push({ name: frameName(bp.port, str(r.fn), "original") }) - 1;
      const fp = frames.push({ name: frameName(bp.port, str(r.fn), "port") }) - 1;
      events.push({ at: t, type: "O", frame: fo });
      events.push({ at: t + origNs, type: "C", frame: fo });
      events.push({ at: t + origNs, type: "O", frame: fp });
      events.push({ at: t + origNs + portNs, type: "C", frame: fp });
      t += origNs + portNs;
    }
    profiles.push({ type: "evented", name: bp.port + " bench", unit: "nanoseconds", startValue: 0, endValue: t, events: events });
  }
  const out = {
    $schema: "https://www.speedscope.app/schema/export.json",
    exported: { profile: "typescript-anything bench" },
    shared: { frames: frames },
    profiles: profiles,
  };
  return JSON.stringify(out, null, 2) + "\n";
}

// ---------------------------------------------------------------------------
// 13. Chrome trace
// ---------------------------------------------------------------------------

function renderTrace(doc: ReportDoc): string {
  const d = docOf(doc);
  const events: { name: string; ph: string; ts: number; dur: number; pid: number; tid: number; args: Record<string, unknown> }[] = [];
  let ts = 0;
  for (const st of arr(d.stages)) {
    const durUs = Math.round(Math.max(0, or0(st.ms)) * 1000);
    events.push({ name: "tsa:" + str(st.stage, "stage"), ph: "X", ts: Math.round(ts), dur: durUs, pid: 1, tid: 1, args: { ok: st.ok === true, summary: str(st.summary) } });
    ts += durUs;
  }
  for (const p of arr(d.ports)) {
    const gate = p.gate ?? null;
    events.push({ name: "tsa:gate:" + str(p.port), ph: "X", ts: Math.round(ts), dur: 0, pid: 1, tid: 1, args: { port: str(p.port), passed: gate === null ? null : gate.passed === true } });
  }
  return JSON.stringify({ traceEvents: events }, null, 2) + "\n";
}

// ---------------------------------------------------------------------------
// Registry (13 renderers)
// ---------------------------------------------------------------------------

export const RENDERERS: Renderer[] = [
  { id: "term", ext: ".txt", name: "Terminal", render: (doc: ReportDoc): string => renderTermView(doc, true) },
  { id: "text", ext: ".txt", name: "Plain text", render: (doc: ReportDoc): string => renderTermView(doc, false) },
  { id: "json", ext: ".json", name: "JSON", render: renderJson },
  { id: "jsonl", ext: ".jsonl", name: "JSON lines", render: renderJsonl },
  { id: "markdown", ext: ".md", name: "Markdown", render: renderMarkdown },
  { id: "html", ext: ".html", name: "HTML", render: renderHtml },
  { id: "sarif", ext: ".sarif", name: "SARIF 2.1.0", render: renderSarif },
  { id: "junit", ext: ".xml", name: "JUnit XML", render: renderJUnit },
  { id: "csv", ext: ".csv", name: "CSV", render: renderCsv },
  { id: "mermaid", ext: ".mmd", name: "Mermaid", render: renderMermaid },
  { id: "dot", ext: ".dot", name: "GraphViz", render: renderDot },
  { id: "speedscope", ext: ".speedscope.json", name: "Speedscope", render: renderSpeedscope },
  { id: "chrome-trace", ext: ".trace.json", name: "Chrome trace", render: renderTrace },
];
