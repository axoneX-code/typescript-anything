/**
 * completions.ts + manpage.ts content — shell completions and the roff
 * manual page, both generated from the COMMANDS table so they can never
 * drift from the CLI.
 */

import { COMMANDS } from "./cli.js";
import { VERSION } from "./util.js";

export function completions(shell: "bash" | "zsh" | "fish"): string {
  const names = COMMANDS.map((c) => c.name).join(" ");
  if (shell === "bash") {
    return [
      `# typescript-anything bash completion`,
      `_tsa() {`,
      `  local cur cmds`,
      `  cur="${"$(cur)"}"`,
      `  cmds="${names}"`,
      `  if [[ $COMP_CWORD -eq 1 ]]; then`,
      `    COMPREPLY=( $(compgen -W "$cmds" -- "$cur") )`,
      `    return`,
      `  fi`,
      `  case "$2" in`,
      `    --*) COMPREPLY=( $(compgen -W '--json --force --port --module --format --out --seed --count --iterations --budget --pct --only --skip --actual --adopt --lang --shell --category --limit --apply --verify --set --get --keys --md --tap --quiet --t --all --command --debounce --cpu-prof --top --functions --merge --exclude --categories --float-tolerance --ignore-key-order --sources --bench --statement --confidence --authority --question --why --loc --include --output' -- "$cur") ) ;;`,
      `  esac`,
      `  return 0`,
      `}`,
      `complete -F _tsa tsa typescript-anything 2>/dev/null`,
    ].join("\n");
  }
  if (shell === "zsh") {
    return [
      `#compdef tsa`,
      `# typescript-anything zsh completion`,
      `_tsa() {`,
      `  local -a cmds`,
      `  cmds=(${COMMANDS.map((c) => `${c.name}:${c.summary.replace(/:/g, " -").replace(/[\[\]<>]/g, "")}`).join(" ")})`,
      `  _describe 'command' cmds`,
      `}`,
      `_tsa "$@"`,
    ].join("\n");
  }
  return [
    `# typescript-anything fish completion`,
    ...COMMANDS.map((c) => `complete -c tsa -n "__fish_use_subcommand" -a "${c.name}" -d "${c.summary.replace(/"/g, "'")}"`),
    `complete -c tsa -l json -d "machine-readable output"`,
    `complete -c tsa -l force -d "override safety checks"`,
    `complete -c tsa -l port -d "port id"`,
  ].join("\n");
}

export function manPage(): string {
  const lines: string[] = [];
  lines.push(`.\" typescript-anything manual`);
  lines.push(`.TH typescript-anything 1 "${new Date().toISOString().slice(0, 10)}" "typescript-anything ${VERSION}" "User Commands"`);
  lines.push(`.SH NAME`);
  lines.push(`typescript-anything, tsa \\- rewrite any app's logic in TypeScript, one verified unit at a time`);
  lines.push(`.SH SYNOPSIS`);
  lines.push(`.B tsa`);
  `.IR command `;
  lines.push(`[\\fB\\-\\-json\\fR] [\\fIargs\\fR]`);
  lines.push(`.SH DESCRIPTION`);
  lines.push(`Record the original's real behavior (cases.jsonl), let an agent write port.ts, replay every recorded case, diff byte-for-byte with float-only tolerance, bench with Welch statistics, gate through 40 rules, then swap the port in with marker blocks and per-unit runtime kill switches. Proof, not vibes.`);
  const groups = new Map<string, typeof COMMANDS>();
  for (const c of COMMANDS) {
    if (!groups.has(c.group)) groups.set(c.group, []);
    groups.get(c.group)!.push(c);
  }
  lines.push(`.SH COMMANDS`);
  for (const [group, cmds] of groups) {
    lines.push(`.SS ${group}`);
    for (const c of cmds) {
      lines.push(`.TP`);
      lines.push(`.B ${c.name}`);
      lines.push(`${c.summary}. Flags: ${c.flags.join(" ").replace(/--/g, "\\-\\-")}`);
    }
  }
  lines.push(`.SH KILL SWITCHES`);
  lines.push(`.B TSA_DISABLE=1`);
  lines.push(`every enabled unit runs its original. Per unit:`);
  lines.push(`.B TSA_UNIT_<ID>=1`);
  lines.push(`.SH FILES`);
  lines.push(`.TP`);
  lines.push(`.B .tsa/ports/<id>/`);
  lines.push(`port.ts, cases.jsonl, diff.json, bench.json, gate.json, known-diffs.jsonl, evidence.jsonl, unknowns.jsonl, TASK.md`);
  lines.push(`.TP`);
  lines.push(`.B .tsa/state.json`);
  lines.push(`per-unit switch state; .tsa/audit.jsonl is the hash-chained trail.`);
  lines.push(`.SH EXIT STATUS`);
  lines.push(`0 on success, 1 on gate/verify failure, 2 on usage errors.`);
  return lines.join("\n");
}
