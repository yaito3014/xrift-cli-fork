import { Argument, Command } from 'commander';
import {
  completionShells,
  generateCompletionScript,
  type CompletionShell,
} from '../lib/completion.js';

export const completionCommand = new Command('completion')
  .description('Output a shell completion script')
  .addArgument(new Argument('<shell>', 'Shell to generate for').choices(completionShells))
  .action((shell: CompletionShell, _options: unknown, command: Command) => {
    let root = command;
    while (root.parent) root = root.parent;
    process.stdout.write(generateCompletionScript(root, shell));
  });
