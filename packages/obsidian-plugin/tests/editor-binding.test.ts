import { Compartment, EditorState, StateEffect } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { Window } from "happy-dom";
import { editorInfoField } from "obsidian";
import { expect, it, vi } from "vitest";
import * as Y from "yjs";

import type { EditorDocuments } from "../src/presentation/editor/editor-binding";
import { EditorBinding } from "../src/presentation/editor/editor-binding";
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

function mockBinding() {
	const doc = new Y.Doc();
	const state = EditorState.create({ extensions: [editorInfoField] });
	const dispatch = vi.fn();
	const view = { state, dispatch } as unknown as EditorView;
	const engine = {
		getDoc: () => doc,
		ensureDoc: async (_path: string, attach: (value: Y.Doc) => boolean) => {
			attach(doc);
			return doc;
		},
		releaseDoc: vi.fn(),
		getAwareness: () => undefined,
		setSelection: vi.fn(),
		clearSelection: vi.fn(),
	};
	const getEngine = vi.fn<() => EditorDocuments | undefined>(() => engine);
	const report = vi.fn();
	const binding = new EditorBinding(view, new Compartment(), getEngine, report);
	return { doc, dispatch, engine, getEngine, report, binding };
}

it("バインドに失敗したペインを閉じても別ペインが保持している文書を解放しない", async () => {
	const { doc, dispatch, engine, report, binding } = mockBinding();
	const error = new Error("Dispatch failed");
	dispatch.mockImplementationOnce(() => {
		throw error;
	});
	await vi.waitFor(() => expect(report).toHaveBeenCalledWith(error));
	binding.destroy();
	expect(engine.releaseDoc).not.toHaveBeenCalled();
	doc.destroy();
});

it("バインドの解除に失敗してもペインを閉じる際に文書を解放する", async () => {
	const { doc, dispatch, engine, getEngine, report, binding } = mockBinding();
	await vi.waitFor(() => expect(dispatch).toHaveBeenCalledOnce());
	const error = new Error("Dispatch failed");
	dispatch.mockImplementationOnce(() => {
		throw error;
	});
	getEngine.mockReturnValue(undefined);
	binding.update();
	await vi.waitFor(() => expect(report).toHaveBeenCalledWith(error));
	binding.destroy();
	expect(engine.releaseDoc).toHaveBeenCalledExactlyOnceWith(doc);
	doc.destroy();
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
