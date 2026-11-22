/**
 * index.ts — programmatic API for tests and integrations.
 *
 *   const tsa = require("typescript-anything");
 *   await tsa.analyze({ path: "./src" });
 *   tsa.record({ port: "slugify" });
 *   const d = tsa.diff({ port: "slugify" });
 *   const gates = await tsa.gate({ port: "slugify" });
 */

export { VERSION, TOOL_NAME, ROOT_DIR } from "./util";
export { cmdAnalyze } from "./analyze";
export { cmdScan } from "./scan";
export { cmdBridge } from "./scaffold";
export { cmdRecord } from "./record";
export { cmdFuzz, generatorIndex, generateFuzzRows } from "./fuzzcore";
export { cmdBuild } from "./build";
export { cmdDiff } from "./diff";
export { cmdBench } from "./bench";
export { cmdGate, readGateRun } from "./gate";
export { runGates, buildGateCtx } from "./gatecore";
export { cmdEnable, cmdDisable, cmdCanary } from "./enable";
export { cmdVerify, cmdSwitches } from "./verify";
export { cmdGo } from "./pipeline";
export { cmdReport, buildReportDoc } from "./report";
export { cmdStatus } from "./status";
export { cmdDoctor } from "./doctor";
export { cmdCasesList, cmdCasesStats, cmdCasesDedupe, cmdCasesMerge } from "./casescmd";
export { cmdEvidenceAdd, cmdEvidenceList, cmdUnknownsList, cmdUnknownsResolve, cmdEvidenceVerify, evidenceCounts } from "./evidence";
export { cmdInit } from "./init";
export { cmdAppFrontDoor, cmdAppWire, cmdAppLift, cmdAppHarness } from "./appmode";
export { cmdShadow } from "./shadow";
export { cmdPackage } from "./packager";
export { cmdSelftest, describe, it } from "./selftest";
export { featureIndex, featuresMarkdown, mcpFeatureCount } from "./featureindex";
export { FUZZ_GENERATORS } from "./fuzzgen";
export { GATE_RULES } from "./gaterules";
export { RENDERERS } from "./renderers";
export { DOCTOR_CHECKS } from "./doctorchecks";
export { MCP_TOOLS, cmdMcpServer } from "./mcp";
export { encode, decode, canonical, sameEncoded, closeEncoded, normalizeStack, CODECS } from "./codec";
export { tokenize, extractFunctions, fileFacts } from "./lexer";
export { loadConfig, saveConfig, configKeys, DEFAULTS } from "./config";
export { readState, writeState, updateUnit, readAudit, audit, verifyAudit } from "./stateaudit";
export { markerOpen, markerClose, stripMarked, appendMarked, hasMarked, enableShim, enableShimAdvanced, unitEnvName } from "./markers";
export { parseArgs, COMMANDS } from "./cli";
export { Mulberry32, fnv1a32, sha256Hex, sha256File, canonicalJson, welchTTest, mannWhitney, quantile } from "./util";
