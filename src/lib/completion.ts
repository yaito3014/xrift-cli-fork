import type { Command, Option } from 'commander';

export const completionShells = ['bash', 'zsh', 'powershell'] as const;
export type CompletionShell = (typeof completionShells)[number];

export interface CompletionOption {
  flags: string[];
  description: string;
  requiresValue: boolean;
}

export interface CompletionNode {
  name: string;
  description: string;
  subcommands: CompletionNode[];
  options: CompletionOption[];
  argumentChoices: string[];
}

function toCompletionOption(option: Option): CompletionOption {
  return {
    flags: [option.short, option.long].filter((f): f is string => f !== undefined),
    description: option.description,
    requiresValue: option.required,
  };
}

// commander accepts root options after a subcommand (e.g. `xrift upload --verbose`).
// Options of intermediate commands are also accepted there, but they configure that
// command's own action (e.g. `upload --skip-item-scan` is world only), so they are not
// offered. --version is only meaningful on the root command.
function inheritedOptions(command: Command): Option[] {
  let root = command;
  while (root.parent) root = root.parent;
  if (root === command) return [];
  return root.options.filter((o) => !o.hidden && o.long !== '--version');
}

export function buildCompletionTree(command: Command): CompletionNode {
  const help = command.createHelp();
  return {
    name: command.name(),
    description: command.description(),
    subcommands: help.visibleCommands(command).map(buildCompletionTree),
    options: [...help.visibleOptions(command), ...inheritedOptions(command)].map(
      toCompletionOption
    ),
    argumentChoices: command.registeredArguments.flatMap((a) => a.argChoices ?? []),
  };
}

interface PathNode {
  path: string;
  node: CompletionNode;
}

function flatten(node: CompletionNode, parentPath?: string): PathNode[] {
  const path = parentPath === undefined ? node.name : `${parentPath} ${node.name}`;
  return [{ path, node }, ...node.subcommands.flatMap((c) => flatten(c, path))];
}

// Each generated script walks the words before the cursor with the same rules:
// a subcommand name extends the command path, and an option that requires a value
// consumes the following word. These are the "<path>:<word>" keys for those rules.
function transitionKeys(nodes: PathNode[]): { subcommand: string[]; valueOption: string[] } {
  return {
    subcommand: nodes.flatMap(({ path, node }) => node.subcommands.map((c) => `${path}:${c.name}`)),
    valueOption: nodes.flatMap(({ path, node }) =>
      node.options.filter((o) => o.requiresValue).flatMap((o) => o.flags.map((f) => `${path}:${f}`))
    ),
  };
}

interface Candidate {
  name: string;
  description: string;
}

function commandCandidates(node: CompletionNode): Candidate[] {
  return [
    ...node.subcommands.map((c) => ({ name: c.name, description: c.description })),
    ...node.argumentChoices.map((choice) => ({ name: choice, description: '' })),
  ];
}

function optionCandidates(node: CompletionNode): Candidate[] {
  return node.options.flatMap((o) => o.flags.map((f) => ({ name: f, description: o.description })));
}

function shQuote(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`;
}

function bashScript(root: CompletionNode): string {
  const fn = `_${root.name}_completion`;
  const nodes = flatten(root);
  const keys = transitionKeys(nodes);
  const caseArm = (patterns: string[], body: string): string[] =>
    patterns.length === 0 ? [] : [`      ${patterns.map(shQuote).join('|')}) ${body} ;;`];
  const names = (candidates: Candidate[]) => shQuote(candidates.map((c) => c.name).join(' '));

  return [
    `# ${root.name} completion for bash`,
    `# Load with: eval "$(${root.name} completion bash)"`,
    `${fn}() {`,
    '  local cur="${COMP_WORDS[COMP_CWORD]}"',
    `  local cmd_path=${shQuote(root.name)} i=1 word`,
    '  while [ "$i" -lt "$COMP_CWORD" ]; do',
    '    word="${COMP_WORDS[i]}"',
    '    case "$cmd_path:$word" in',
    ...caseArm(keys.subcommand, 'cmd_path="$cmd_path $word"'),
    ...caseArm(keys.valueOption, 'i=$((i + 1))'),
    '    esac',
    '    i=$((i + 1))',
    '  done',
    '  [ "$i" -gt "$COMP_CWORD" ] && return 0',
    "  local cmds='' opts='' candidates line",
    '  case "$cmd_path" in',
    ...nodes.map(
      ({ path, node }) =>
        `    ${shQuote(path)}) cmds=${names(commandCandidates(node))}; opts=${names(optionCandidates(node))} ;;`
    ),
    '  esac',
    '  case "$cur" in',
    '    -*) candidates="$opts" ;;',
    '    *) candidates="$cmds" ;;',
    '  esac',
    '  COMPREPLY=()',
    '  while IFS= read -r line; do',
    '    COMPREPLY+=("$line")',
    '  done < <(compgen -W "$candidates" -- "$cur")',
    '}',
    `complete -F ${fn} ${root.name}`,
    '',
  ].join('\n');
}

function zshScript(root: CompletionNode): string {
  const fn = `_${root.name}`;
  const nodes = flatten(root);
  const keys = transitionKeys(nodes);
  const caseArm = (patterns: string[], body: string): string[] =>
    patterns.length === 0 ? [] : [`      ${patterns.map(shQuote).join('|')}) ${body} ;;`];
  // _describe takes "name:description"; a colon in the name must be escaped
  const described = (candidates: Candidate[]) =>
    `(${candidates
      .map((c) => {
        const name = c.name.replace(/:/g, '\\:');
        return shQuote(c.description === '' ? name : `${name}:${c.description}`);
      })
      .join(' ')})`;

  return [
    `#compdef ${root.name}`,
    `# ${root.name} completion for zsh`,
    `# Load with: eval "$(${root.name} completion zsh)" (after compinit)`,
    `${fn}() {`,
    `  local cmd_path=${shQuote(root.name)} word`,
    '  local -i i=2',
    '  local -a cmds opts',
    '  while (( i < CURRENT )); do',
    '    word=${words[i]}',
    '    case "$cmd_path:$word" in',
    ...caseArm(keys.subcommand, 'cmd_path="$cmd_path $word"'),
    ...caseArm(keys.valueOption, 'i+=1'),
    '    esac',
    '    i+=1',
    '  done',
    '  (( i > CURRENT )) && return 1',
    '  case $cmd_path in',
    ...nodes.map(
      ({ path, node }) =>
        `    ${shQuote(path)}) cmds=${described(commandCandidates(node))}; opts=${described(optionCandidates(node))} ;;`
    ),
    '  esac',
    '  if [[ ${words[CURRENT]} == -* ]]; then',
    '    _describe -t options option opts',
    '  else',
    '    _describe -t commands command cmds',
    '  fi',
    '}',
    `if [[ \${funcstack[1]} == ${fn} ]]; then`,
    `  ${fn} "$@"`,
    'else',
    `  compdef ${fn} ${root.name}`,
    'fi',
    '',
  ].join('\n');
}

// PowerShell also treats typographic single quotes as quote characters
function psQuote(s: string): string {
  return `'${s.replace(/['\u2018\u2019\u201A\u201B]/g, '$&$&')}'`;
}

function powershellScript(root: CompletionNode): string {
  const nodes = flatten(root);
  const keys = transitionKeys(nodes);
  const switchArms = (patterns: string[], body: string): string[] =>
    patterns.map((p) => `            ${psQuote(p)} { ${body} }`);
  // CompletionResult rejects an empty tooltip
  const pairs = (candidates: Candidate[]) =>
    `@(${candidates
      .flatMap((c) => [psQuote(c.name), psQuote(c.description === '' ? c.name : c.description)])
      .join(', ')})`;

  return [
    `# ${root.name} completion for PowerShell`,
    `# Load with: ${root.name} completion powershell | Out-String | Invoke-Expression`,
    `Register-ArgumentCompleter -Native -CommandName ${psQuote(root.name)} -ScriptBlock {`,
    '    param($wordToComplete, $commandAst, $cursorPosition)',
    '    $words = @($commandAst.CommandElements |',
    '        Where-Object { $_.Extent.EndOffset -lt $cursorPosition } |',
    '        ForEach-Object { $_.Extent.Text })',
    `    $cmdPath = ${psQuote(root.name)}`,
    '    $i = 1',
    '    while ($i -lt $words.Count) {',
    '        $word = $words[$i]',
    '        switch -Exact -CaseSensitive ("${cmdPath}:$word") {',
    ...switchArms(keys.subcommand, '$cmdPath = "$cmdPath $word"'),
    ...switchArms(keys.valueOption, '$i++'),
    '        }',
    '        $i++',
    '    }',
    '    if ($i -gt $words.Count) { return }',
    "    $isOption = $wordToComplete.StartsWith('-')",
    '    $candidates = switch -Exact -CaseSensitive ($cmdPath) {',
    ...nodes.map(
      ({ path, node }) =>
        `        ${psQuote(path)} { if ($isOption) { ${pairs(optionCandidates(node))} } else { ${pairs(commandCandidates(node))} } }`
    ),
    '    }',
    "    $resultType = if ($isOption) { 'ParameterName' } else { 'ParameterValue' }",
    '    for ($j = 0; $j -lt $candidates.Count; $j += 2) {',
    '        $name = $candidates[$j]',
    '        if ($name.StartsWith($wordToComplete, [System.StringComparison]::Ordinal)) {',
    '            [System.Management.Automation.CompletionResult]::new($name, $name, $resultType, $candidates[$j + 1])',
    '        }',
    '    }',
    '}',
    '',
  ].join('\n');
}

export function generateCompletionScript(program: Command, shell: CompletionShell): string {
  const tree = buildCompletionTree(program);
  switch (shell) {
    case 'bash':
      return bashScript(tree);
    case 'zsh':
      return zshScript(tree);
    case 'powershell':
      return powershellScript(tree);
  }
}
