import { defineCommand } from "citty";
import type { ArgsDef, CommandContext, CommandDef } from "citty";
import { isValiError } from "valibot";

import type { CliContext } from "./context";

export function requireSubcommandFirst({ rawArgs }: { rawArgs: string[] }) {
	if (rawArgs[0]?.startsWith("-") === true) {
		throw new Error("Place options after the command. See --help for usage.");
	}
}

export function defineAction<const T extends ArgsDef>(
	context: CliContext,
	command: Omit<CommandDef<T>, "args" | "run"> & {
		args: T;
		run: (args: CommandContext<T>) => Promise<void>;
	},
) {
	const options = new Set(["_", ...Object.keys(command.args)]);
	for (const name of Object.keys(command.args)) {
		options.add(name.replaceAll(/-([a-z])/gu, (_, letter: string) => letter.toUpperCase()));
	}
	return defineCommand({
		...command,
		async run(args) {
			try {
				if (Object.keys(args.args).some((name) => !options.has(name))) {
					throw new Error("Unknown option. See --help for supported options.");
				}
				await command.run(args);
			} catch (error) {
				context.error(errorMessage(error));
				context.exitCode = 1;
			}
		},
	});
}

function errorMessage(error: unknown): string {
	if (error instanceof SyntaxError || isValiError(error)) {
		return "Invalid data received or stored.";
	}
	if (error instanceof Error && "syscall" in error && "code" in error) {
		return `File operation failed (${String(error.syscall)}, ${String(error.code)}).`;
	}
	if (error instanceof Error) {
		return error.message;
	}

	return "Command failed.";
}
