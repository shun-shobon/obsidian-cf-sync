import { afterEach, describe, expect, it } from "vitest";

import type { ApiPort } from "../src/sync/ports/api-port";
import { SyncEngine } from "../src/sync/usecase/sync-engine";
import { withAttachments } from "./helpers/attachment-api";
import { Store } from "./helpers/memory-store";
import { Server } from "./helpers/sync-server";
import { Vault } from "./helpers/sync-vault";

const encode = (text: string) => new TextEncoder().encode(text);
const engines: SyncEngine[] = [];

afterEach(async () => {
	for (const engine of engines.splice(0)) {
		await engine.dispose();
	}
});

async function started(path: string, content = encode("text")) {
	const server = new Server();
	const api: ApiPort = { ...server.api, ...withAttachments(server).api };
	const vault = new Vault();
	await vault.write(path, content);
	const engine = new SyncEngine({
		deviceId: crypto.randomUUID(),
		deviceName: "Test device",
		vault,
		api,
		store: new Store(),
		onStatus() {},
		onConflict() {},
		confirmInitial: async () => true,
	});
	engines.push(engine);
	await engine.start();

	return { api, vault, engine };
}

async function remoteFiles(api: ApiPort) {
	const { files } = await api.snapshot();

	return files.map(({ path, kind }) => ({ path, kind }));
}

describe("renaming a file to an extension of the other kind", () => {
	it("continues a note renamed to an attachment as an attachment", async () => {
		const { api, vault, engine } = await started("note.md");
		const binary = new Uint8Array([0xff, 0xfe, 0xfd]);

		await vault.rename("note.md", "note.png");
		await engine.captureRename("note.md", "note.png");
		await vault.write("note.png", binary);
		await engine.capture("note.png");
		await engine.syncNow();

		expect(await remoteFiles(api)).toEqual([{ path: "note.png", kind: "blob" }]);
		expect(vault.files.get("note.png")).toEqual(binary);
	});

	it("continues an attachment renamed to a note as a note that editors can open", async () => {
		const { api, vault, engine } = await started("note.txt");

		await vault.rename("note.txt", "note.md");
		await engine.captureRename("note.txt", "note.md");
		await engine.syncNow();

		expect(await remoteFiles(api)).toEqual([{ path: "note.md", kind: "text" }]);
		const doc = await engine.ensureDoc("note.md", () => true);
		expect(doc?.getText("content").toString()).toBe("text");
	});

	it("keeps an attachment whose content cannot be read as a note", async () => {
		const shiftJis = new Uint8Array([0x83, 0x65, 0x83, 0x58, 0x83, 0x67]);
		const { api, vault, engine } = await started("memo.txt", shiftJis);

		await vault.rename("memo.txt", "memo.md");
		await expect(engine.captureRename("memo.txt", "memo.md")).rejects.toThrow(
			"memo.md is not UTF-8 text",
		);
		await engine.syncNow();

		expect(await remoteFiles(api)).toEqual([{ path: "memo.txt", kind: "blob" }]);
		expect(vault.files.get("memo.md")).toEqual(shiftJis);
	});
});
