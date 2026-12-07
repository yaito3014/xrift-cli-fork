import { describe, it, expect, beforeAll, afterAll } from '@jest/globals';
import { Argument, Command } from 'commander';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  buildCompletionTree,
  generateCompletionScript,
  type CompletionShell,
} from '../completion.js';

// Mirrors the real command tree; index.ts cannot be imported because it calls parse().
function createFixtureProgram(): Command {
  const program = new Command('xrift')
    .description('XRift CLI')
    .version('0.0.0', '-v, --version', 'Display version')
    .helpOption('-h, --help', 'Display help')
    .option('--verbose', 'Show verbose output');

  const create = program.command('create').description('Create a new project');
  create
    .command('world')
    .description("Create a world (it's interactive)")
    .argument('[project-name]', 'Project name')
    .option('-t, --template <repository>', 'Template repository')
    .option('--skip-install', 'Skip dependency installation')
    .option('-y, --no-interactive', 'Disable interactive mode');
  create.command('item').description('Create an item');

  program.command('login').description('Log in (it\u2019s browser based)');

  const upload = program
    .command('upload')
    .description('Upload to XRift')
    .option('--skip-check', 'Skip security check');
  upload
    .command('world')
    .description('Upload a world')
    .option('--skip-item-scan', 'Skip item scan');
  upload.command('item').description('Upload an item');

  program
    .command('completion')
    .description('Output shell completion script')
    .addArgument(new Argument('<shell>', 'Shell').choices(['bash', 'zsh', 'powershell']));

  return program;
}

describe('buildCompletionTree', () => {
  const tree = buildCompletionTree(createFixtureProgram());

  it('サブコマンドを階層ごとに列挙する', () => {
    expect(tree.name).toBe('xrift');
    expect(tree.subcommands.map((c) => c.name)).toEqual([
      'create',
      'login',
      'upload',
      'completion',
      'help',
    ]);
    const create = tree.subcommands.find((c) => c.name === 'create')!;
    expect(create.subcommands.map((c) => c.name)).toEqual(['world', 'item', 'help']);
    expect(create.description).toBe('Create a new project');
  });

  it('オプションの短縮形と長形式、値の有無を保持する', () => {
    const world = tree.subcommands
      .find((c) => c.name === 'create')!
      .subcommands.find((c) => c.name === 'world')!;
    expect(world.options).toContainEqual({
      flags: ['-t', '--template'],
      description: 'Template repository',
      requiresValue: true,
    });
    expect(world.options).toContainEqual({
      flags: ['-y', '--no-interactive'],
      description: 'Disable interactive mode',
      requiresValue: false,
    });
    expect(world.options).toContainEqual({
      flags: ['-h', '--help'],
      description: 'Display help',
      requiresValue: false,
    });
  });

  it('ルートのオプションを引き継ぐが、--version と中間コマンドのオプションは引き継がない', () => {
    expect(tree.options.flatMap((o) => o.flags)).toEqual(
      expect.arrayContaining(['-v', '--version', '--verbose'])
    );
    const upload = tree.subcommands.find((c) => c.name === 'upload')!;
    const uploadWorld = upload.subcommands.find((c) => c.name === 'world')!;
    const flags = uploadWorld.options.flatMap((o) => o.flags);
    expect(flags).toEqual(expect.arrayContaining(['--skip-item-scan', '--verbose']));
    expect(flags).not.toContain('--version');
    expect(flags).not.toContain('--skip-check');
  });

  it('引数の choices を候補として持つ', () => {
    const completion = tree.subcommands.find((c) => c.name === 'completion')!;
    expect(completion.argumentChoices).toEqual(['bash', 'zsh', 'powershell']);
  });
});

function shellAvailable(command: string, args: string[]): boolean {
  return spawnSync(command, args, { stdio: 'ignore' }).status === 0;
}

let tmpDir: string;
let emptyDir: string;
beforeAll(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'xrift-completion-test-'));
  emptyDir = path.join(tmpDir, 'empty');
  fs.mkdirSync(emptyDir);
});
afterAll(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

function writeScript(shell: CompletionShell): string {
  // PowerShell only dot-sources files with a .ps1 extension
  const file = path.join(tmpDir, shell === 'powershell' ? 'xrift.ps1' : `xrift.${shell}`);
  fs.writeFileSync(file, generateCompletionScript(createFixtureProgram(), shell));
  return file;
}

// Returns the candidates for an input line, with the cursor at its end
type Complete = (line: string) => string[];

function lines(stdout: string): string[] {
  return stdout.split('\n').filter((l) => l !== '');
}

function completeWithBash(scriptFile: string): Complete {
  return (line) => {
    const words = line.split(' ');
    const quoted = words.map((w) => `'${w}'`).join(' ');
    const result = spawnSync(
      'bash',
      [
        '--norc',
        '--noprofile',
        '-c',
        `source "$1"; COMP_WORDS=(${quoted}); COMP_CWORD=${words.length - 1}; ` +
          `_xrift_completion; printf '%s\\n' "\${COMPREPLY[@]}"`,
        'bash',
        scriptFile,
      ],
      { encoding: 'utf-8' }
    );
    expect(result.stderr).toBe('');
    return lines(result.stdout);
  };
}

// Stubs _describe and compdef instead of loading compinit. Like the real _describe,
// the stub keeps only candidates prefixed by the word being completed.
function completeWithZsh(scriptFile: string): Complete {
  return (line) => {
    const words = line.split(' ');
    const quoted = words.map((w) => `'${w}'`).join(' ');
    const result = spawnSync(
      'zsh',
      [
        '-f',
        '-c',
        'compdef() { :; }; ' +
          '_describe() { local -a items; local n; items=("${(@P)4}"); ' +
          'for n in "${items[@]%%:*}"; do [[ $n == "${words[CURRENT]}"* ]] && print -r -- $n; done; }; ' +
          `source "$1"; words=(${quoted}); CURRENT=${words.length}; _xrift`,
        'zsh',
        scriptFile,
      ],
      { encoding: 'utf-8' }
    );
    expect(result.stderr).toBe('');
    return lines(result.stdout);
  };
}

function completeWithPowerShell(scriptFile: string): Complete {
  return (line) => {
    const result = spawnSync(
      'pwsh',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        `. '${scriptFile}'; ` +
          `(TabExpansion2 -inputScript '${line}' -cursorColumn ${line.length}).CompletionMatches | ` +
          'ForEach-Object { $_.CompletionText }',
      ],
      // With no candidates PowerShell falls back to path completion in the current
      // directory, so run in an empty one to observe only the script's own candidates
      { encoding: 'utf-8', cwd: emptyDir }
    );
    expect(result.stderr).toBe('');
    return lines(result.stdout);
  };
}

const shells: Array<{
  shell: CompletionShell;
  available: () => boolean;
  completer: (scriptFile: string) => Complete;
}> = [
  {
    shell: 'bash',
    available: () => shellAvailable('bash', ['-c', ':']),
    completer: completeWithBash,
  },
  {
    shell: 'zsh',
    available: () => shellAvailable('zsh', ['-f', '-c', ':']),
    completer: completeWithZsh,
  },
  {
    shell: 'powershell',
    available: () => shellAvailable('pwsh', ['-NoProfile', '-Command', 'exit 0']),
    completer: completeWithPowerShell,
  },
];

describe.each(shells)('generateCompletionScript($shell)', ({ shell, available, completer }) => {
  // Skipped where the shell is not installed
  const run = available() ? it : it.skip;
  let complete: Complete;
  beforeAll(() => {
    if (available()) complete = completer(writeScript(shell));
  });

  run('トップレベルのサブコマンドを補完する', () => {
    expect(complete('xrift ')).toEqual(['create', 'login', 'upload', 'completion', 'help']);
  });

  run('入力途中の単語で絞り込む', () => {
    expect(complete('xrift up')).toEqual(['upload']);
  });

  run('ネストしたサブコマンドを補完する', () => {
    expect(complete('xrift create ')).toEqual(['world', 'item', 'help']);
  });

  run('親のオプションを挟んでもサブコマンドをたどる', () => {
    expect(complete('xrift --verbose upload ')).toEqual(['world', 'item', 'help']);
  });

  run('- で始まる単語ではそのコマンドのオプションを補完する', () => {
    expect(complete('xrift create world --s')).toEqual(['--skip-install']);
    expect(complete('xrift upload world --')).toEqual(
      expect.arrayContaining(['--help', '--skip-item-scan', '--verbose'])
    );
  });

  run('値を取るオプションの値は候補を出さず、その次からは補完を再開する', () => {
    expect(complete('xrift create world -t ')).toEqual([]);
    expect(complete('xrift create world -t repo --no')).toEqual(['--no-interactive']);
  });

  run('引数の choices を補完する', () => {
    expect(complete('xrift completion ')).toEqual(['bash', 'zsh', 'powershell']);
    expect(complete('xrift completion z')).toEqual(['zsh']);
  });
});
