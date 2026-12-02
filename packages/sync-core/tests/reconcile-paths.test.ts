import { digest } from "@cf-sync/protocol";
import { afterEach, describe, expect, it } from "vitest";
import * as Y from "yjs";

import { SyncEngine } from "../src/sync/usecase/sync-engine";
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

async function started() {
	const server = new Server();
	const vault = new Vault();
	await vault.write("Inbox.md", encode("old"));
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
	await engine.start();
	const old = [...server.docs.values()][0]!;

	return { server, vault, engine, old };
}

/** The snapshot lists files in the order of their IDs, so a newer file can come before the one it replaced. */
async function createRemotelyFirst(server: Server, path: string, text: string) {
	const doc = new Y.Doc();
	doc.getText("content").insert(0, text);
	const revision = ++server.revision;
	const file = {
		id: crypto.randomUUID(),
		path,
		kind: "text" as const,
		revision,
		pathRevision: revision,
		digest: await digest(encode(text)),
		size: text.length,
		conflict: false,
	};
	server.docs = new Map([[file.id, { doc, file }], ...server.docs]);
}

describe("a new remote file at a path that another file held", () => {
	it("is received when the other file was renamed", async () => {
		const { server, vault, engine, old } = await started();

		engine.pause();
		old.file.path = "Archive.md";
		old.file.pathRevision = ++server.revision;
		old.file.revision = server.revision;
		await createRemotelyFirst(server, "Inbox.md", "new");
		await engine.resume();

		expect(vault.text("Archive.md")).toBe("old");
		expect(vault.text("Inbox.md")).toBe("new");
	});

	it("is received when the other file was deleted", async () => {
		const { server, vault, engine, old } = await started();

		engine.pause();
		server.docs.delete(old.file.id);
		server.revision++;
		await createRemotelyFirst(server, "Inbox.md", "new");
		await engine.resume();

		expect([...vault.files.keys()]).toEqual(["Inbox.md"]);
		expect(vault.text("Inbox.md")).toBe("new");
	});
});
