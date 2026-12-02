import { EditorState, StateEffect } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { Window } from "happy-dom";
import { editorInfoField } from "obsidian";
import { expect, it, vi } from "vitest";
import * as Y from "yjs";

import { editorExtension } from "../src/presentation/editor/extension";

const switchFile = StateEffect.define<string>();

vi.mock("obsidian", async () => {
	const { StateField } = await import("@codemirror/state");
	return {
		editorInfoField: StateField.define({
			create: () => ({ file: { path: "a.md" } }),
			update(info, transaction) {
				for (const effect of transaction.effects) {
					if (effect.is(switchFile)) return { file: { path: effect.value } };
				}
				return info;
			},
		}),
	};
});

it("同じペインでファイルを切り替えたときに前のノートへ本文を書き込まない", async () => {
	const docs = new Map(
		["a.md", "b.md"].map((path) => {
			const doc = new Y.Doc();
			doc.getText("content").insert(0, path);
			return [path, doc] as const;
		}),
	);
	const engine = {
		getDoc: (path: string) => docs.get(path),
		ensureDoc: async (path: string, attach: (doc: Y.Doc) => boolean) => {
			const doc = docs.get(path)!;
			return attach(doc) ? doc : undefined;
		},
		releaseDoc: vi.fn(),
		getAwareness: () => undefined,
		setSelection: vi.fn(),
		clearSelection: vi.fn(),
	};
	const report = vi.fn();
	const dom = new Window();
	vi.stubGlobal("window", dom);
	vi.stubGlobal("document", dom.document);
	vi.stubGlobal("MutationObserver", dom.MutationObserver);
	vi.stubGlobal("Window", Window);
	const view = new EditorView({
		state: EditorState.create({
			doc: "a.md",
			extensions: [editorInfoField, editorExtension(() => engine, report)],
		}),
		parent: document.body,
	});
	try {
		await Promise.resolve();
		view.dispatch({ changes: { from: 0, to: 4, insert: "b.md" }, effects: switchFile.of("b.md") });
		await vi.waitFor(() => expect(engine.releaseDoc).toHaveBeenCalledWith(docs.get("a.md")));
		view.dispatch({ changes: { from: 4, insert: "!" } });
		expect(docs.get("a.md")!.getText("content").toString()).toBe("a.md");
		expect(docs.get("b.md")!.getText("content").toString()).toBe("b.md!");
		expect(report).not.toHaveBeenCalled();
	} finally {
		view.destroy();
		for (const doc of docs.values()) doc.destroy();
		vi.unstubAllGlobals();
		await dom.happyDOM.close();
	}
});
