import { TFile, TFolder } from "obsidian";
import type { Plugin, TAbstractFile } from "obsidian";
import { expect, it, vi } from "vitest";

import type { PluginController } from "../src/presentation/plugin-controller";
import { registerVaultEvents } from "../src/presentation/vault-events";

vi.mock("obsidian", () => ({ TFile: vi.fn(), TFolder: vi.fn() }));

it("フォルダの移動直後に子ノートの名前が変わっても移動元から順に記録する", async () => {
	const handlers = new Map<string, (file: TAbstractFile, oldPath: string) => void>();
	const plugin = {
		registerEvent: vi.fn(),
		app: {
			vault: {
				on: (event: string, callback: (file: TAbstractFile, oldPath: string) => void) =>
					handlers.set(event, callback),
			},
		},
	} as unknown as Plugin;
	const pending: Promise<void>[] = [];
	let finish!: () => void;
	const firstCapture = new Promise<void>((done) => {
		finish = done;
	});
	const captureRename = vi.fn(async () => {}).mockReturnValueOnce(firstCapture);
	const controller = {
		vault: { isOwnEvent: async () => false },
		engine: { captureRename },
		run: (action: () => Promise<void>) => pending.push(action()),
	} as unknown as PluginController;
	registerVaultEvents(plugin, controller);
	const first = Object.assign(new TFile(), { path: "new/a.md" });
	const second = Object.assign(new TFile(), { path: "new/b.md" });
	const folder = Object.assign(new TFolder(), { path: "new", children: [first, second] });

	const rename = handlers.get("rename")!;
	rename(folder, "old");
	second.path = "new/c.md";
	rename(second, "new/b.md");
	await Promise.resolve();
	finish();
	await Promise.all(pending);
	expect(captureRename.mock.calls).toEqual([
		["old/a.md", "new/a.md"],
		["old/b.md", "new/b.md"],
		["new/b.md", "new/c.md"],
	]);
});
