import { defineCommand } from "citty";
import type { ArgsDef, CommandContext, CommandDef } from "citty";

import type { CliContext } from "./context";

type ActionDef<T extends ArgsDef> = Omit<CommandDef<T>, "args" | "run"> & {
	args: T;
	run: (context: CommandContext<T>) => Promise<void>;
};

/** Defines a command that reports a failure as its message and exit code 1. */
export function defineAction<const T extends ArgsDef>(context: CliContext, command: ActionDef<T>) {
	return defineCommand({
		...command,
		async run(commandContext) {
			try {
				rejectUnknownOptions(command.args, commandContext.args);
				await command.run(commandContext);
			} catch (error) {
				// An error left to citty is printed with its stack trace and every field it carries.
				context.error(errorMessage(error));
				context.exitCode = 1;
			}
		},
	});
}

// citty ignores options it does not know, so a mistyped --dry-run would start a real synchronization.
function rejectUnknownOptions(definitions: ArgsDef, args: Record<string, unknown>) {
	const known = new Set(["_"]);

	for (const name of Object.keys(definitions)) {
		known.add(name);
		known.add(camelCase(name));
	}

	const unknown = Object.keys(args).filter((name) => !known.has(name));

	if (unknown.length > 0) {
		throw new Error(`Unknown option: ${unknown.map(flag).join(", ")}. See --help.`);
	}
}

// citty also accepts each option in camelCase, such as --dryRun.
function camelCase(name: string): string {
	return name.replaceAll(/-([a-z])/gu, (_match, letter: string) => letter.toUpperCase());
}

function flag(name: string): string {
	if (name.length === 1) {
		return `-${name}`;
	}

	return `--${name}`;
}

function errorMessage(error: unknown): string {
	if (error instanceof Error) {
		return error.message;
	}

	return String(error);
}

// citty drops options written before the subcommand name without reporting them.
export function requireSubcommandFirst({ rawArgs }: { rawArgs: string[] }) {
	if (rawArgs[0]?.startsWith("-") === true) {
		throw new Error("Place options after the command. See --help.");
	}
}
