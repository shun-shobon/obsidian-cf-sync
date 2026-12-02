import { TFile, TFolder } from "obsidian";
import type { Plugin, TAbstractFile } from "obsidian";

import type { PluginController } from "./plugin-controller";

function descendantFiles(file: TAbstractFile): TFile[] {
	if (file instanceof TFile) {
		return [file];
	}

	if (file instanceof TFolder) {
		return file.children.flatMap(descendantFiles);
	}

	return [];
}

async function captureFile(
	controller: PluginController,
	file: TAbstractFile,
	type: "create" | "modify",
) {
	if (!(file instanceof TFile)) {
		return;
	}

	const path = file.path;

	if (!(await controller.vault.isOwnEvent({ type, file, path }))) {
		await controller.engine?.capture(path);
	}
}

async function captureDelete(controller: PluginController, file: TAbstractFile) {
	await Promise.all(
		descendantFiles(file).map(async (child) => {
			const path = child.path;
			if (!(await controller.vault.isOwnEvent({ type: "delete", file: child, path }))) {
				await controller.engine?.captureDelete(path);
			}
		}),
	);
}

async function captureRename(controller: PluginController, file: TAbstractFile, oldPath: string) {
	const parentPath = file.path;
	await Promise.all(
		descendantFiles(file).map(async (child) => {
			const path = child.path;
			const previous = oldPath + path.slice(parentPath.length);
			if (
				!(await controller.vault.isOwnEvent({
					type: "rename",
					file: child,
					path,
					oldPath: previous,
				}))
			) {
				await controller.engine?.captureRename(previous, path);
			}
		}),
	);
}

export function registerVaultEvents(plugin: Plugin, controller: PluginController) {
	const vault = plugin.app.vault;
	plugin.registerEvent(
		vault.on("create", (file) => {
			void controller.run(() => captureFile(controller, file, "create"));
		}),
	);
	plugin.registerEvent(
		vault.on("modify", (file) => {
			void controller.run(() => captureFile(controller, file, "modify"));
		}),
	);
	plugin.registerEvent(
		vault.on("delete", (file) => {
			void controller.run(() => captureDelete(controller, file));
		}),
	);
	plugin.registerEvent(
		vault.on("rename", (file, oldPath) => {
			void controller.run(() => captureRename(controller, file, oldPath));
		}),
	);
}
