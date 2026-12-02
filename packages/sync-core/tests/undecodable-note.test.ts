import { afterEach, describe, expect, it } from "vitest";

import { SyncEngine } from "../src/sync/usecase/sync-engine";
import { Store } from "./helpers/memory-store";
import { Server } from "./helpers/sync-server";
import { Vault } from "./helpers/sync-vault";

const encode = (text: string) => new TextEncoder().encode(text);
const shiftJis = new Uint8Array([0x83, 0x65, 0x83, 0x58, 0x83, 0x67]);
const engines: SyncEngine[] = [];

afterEach(async () => {
	for (const engine of engines.splice(0)) {
		await engine.dispose();
	}
});

function client(vault: Vault) {
	const server = new Server();
	const engine = new SyncEngine({
		deviceId: crypto.randomUUID(),
		deviceName: "Test device",
		vault,
		api: server.api,
		store: new Store(),
		onStatus() {},
		onConflict() {},
		confirmInitial: async () => true,
	});
	engines.push(engine);

	return { server, engine };
}

describe("a note that is not UTF-8 text", () => {
	it("is left untouched when it appears while synchronizing", async () => {
		const vault = new Vault();
		await vault.write("note.md", encode("text"));
		const { server, engine } = client(vault);
		await engine.start();

		await vault.write("memo.md", shiftJis);
		await expect(engine.capture("memo.md")).rejects.toThrow("memo.md is not UTF-8 text");
		await vault.write("note.md", encode("text edited"));
		await engine.capture("note.md");
		await engine.syncNow();

		expect(vault.files.get("memo.md")).toEqual(shiftJis);
		expect([...server.docs.values()].map(({ file }) => file.path)).toEqual(["note.md"]);
	});

	it("is left untouched when it is found by the scan", async () => {
		const vault = new Vault();
		await vault.write("memo.md", shiftJis);
		const { engine } = client(vault);

		await expect(engine.start()).rejects.toThrow("memo.md is not UTF-8 text");
		await expect(engine.refresh()).rejects.toThrow("memo.md is not UTF-8 text");

		expect(vault.files.get("memo.md")).toEqual(shiftJis);
	});
});
