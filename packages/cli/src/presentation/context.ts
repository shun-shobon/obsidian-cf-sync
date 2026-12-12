export interface CliContext {
	env: NodeJS.ProcessEnv;
	output: (text: string) => void;
	error: (text: string) => void;
	exitCode: number;
}
