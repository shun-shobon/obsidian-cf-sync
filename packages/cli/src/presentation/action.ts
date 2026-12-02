import { defineCommand } from "citty";
import type { ArgsDef, CommandContext, CommandDef } from "citty";
import { isValiError } from "valibot";

import type { CliContext } from "./context";

export function defineAction<const T extends ArgsDef>(
	context: CliContext,
	command: Omit<CommandDef<T>, "args" | "run"> & {
		args: T;
		run: (args: CommandContext<T>) => Promise<void>;
	},
) {
	return defineCommand({
		...command,
		async run(args) {
			try {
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
