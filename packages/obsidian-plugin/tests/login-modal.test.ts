import type { App } from "obsidian";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { loginInBrowser } from "../src/presentation/login-modal";
import type { LoginActions } from "../src/presentation/login-modal";

type Listener = (event: { preventDefault: () => void }) => void;

interface FakeElement {
	tag: string;
	options: { text?: string; href?: string; type?: string; placeholder?: string };
	listeners: Map<string, Listener>;
	children: FakeElement[];
	value: string;
	disabled: boolean;
	addEventListener: (type: string, listener: Listener) => void;
	createEl: (tag: string, options: FakeElement["options"]) => FakeElement;
}

const ui = vi.hoisted(() => ({
	desktop: false,
	elements: [] as FakeElement[],
	open: false,
	close: () => {},
}));

function createElement(tag: string, options: FakeElement["options"]): FakeElement {
	const element: FakeElement = {
		tag,
		options,
		listeners: new Map(),
		children: [],
		value: "",
		disabled: false,
		addEventListener: (type, listener) => element.listeners.set(type, listener),
		createEl: (childTag, childOptions) => {
			const child = createElement(childTag, childOptions);
			element.children.push(child);
			return child;
		},
	};

	return element;
}

vi.mock("obsidian", () => ({
	Platform: {
		get isDesktopApp() {
			return ui.desktop;
		},
	},
	Modal: class {
		titleEl = { setText: vi.fn() };
		contentEl = {
			empty: () => {
				ui.elements = [];
			},
			createEl: (tag: string, options: FakeElement["options"]) => {
				const element = createElement(tag, options);
				ui.elements.push(element);
				return element;
			},
		};
		onOpen() {}
		onClose() {}
		open() {
			ui.open = true;
			ui.close = () => this.close();
			this.onOpen();
		}
		close() {
			ui.open = false;
			this.onClose();
		}
	},
}));

const app = {} as unknown as App;
const url = "https://auth.example.com/authorize?state=test&code_challenge=challenge";

function actions(overrides: Partial<LoginActions> = {}): LoginActions {
	return {
		prepare: () => Promise.resolve(url),
		finish: vi.fn(async () => {}),
		report: vi.fn(),
		...overrides,
	};
}

function find(tag: string): FakeElement | undefined {
	const all = ui.elements.flatMap((element) => [element, ...element.children]);

	return all.find((element) => element.tag === tag);
}

function submit(): { preventDefault: () => void } {
	const event = { preventDefault: vi.fn() };
	find("form")?.listeners.get("submit")?.(event);

	return event;
}

beforeEach(() => {
	ui.desktop = false;
	ui.elements = [];
	ui.open = false;
	vi.stubGlobal("window", { open: vi.fn() });
});
afterEach(() => {
	vi.unstubAllGlobals();
});

describe("browser login", () => {
	it("shows progress immediately, then a native mobile link and a field for the login code", async () => {
		let resolve!: (url: string) => void;
		const pending = new Promise<string>((done) => {
			resolve = done;
		});
		const preparation = loginInBrowser(app, actions({ prepare: () => pending }));
		expect(ui.elements.map((element) => element.options.text)).toEqual(["Preparing login…"]);

		resolve(url);
		await preparation;

		const link = find("a");
		expect(link?.options).toEqual({ href: url, text: "Open browser" });
		expect(find("input")?.options).toMatchObject({ type: "text", placeholder: "Login code" });
		expect(find("button")?.options).toEqual({ type: "submit", text: "Log in" });

		const event = { preventDefault: vi.fn() };
		link?.listeners.get("click")?.(event);
		expect(event.preventDefault).not.toHaveBeenCalled();
		expect(window.open).not.toHaveBeenCalled();
		expect(ui.open).toBe(true);
	});

	it("opens the desktop default browser only when the link is clicked and keeps the dialog open", async () => {
		ui.desktop = true;
		await loginInBrowser(app, actions());
		expect(window.open).not.toHaveBeenCalled();

		const event = { preventDefault: vi.fn() };
		find("a")?.listeners.get("click")?.(event);

		expect(event.preventDefault).toHaveBeenCalledOnce();
		expect(window.open).toHaveBeenCalledExactlyOnceWith(url, "_external");
		expect(ui.open).toBe(true);
	});

	it("finishes the login with the pasted code and closes the dialog", async () => {
		const login = actions();
		await loginInBrowser(app, login);
		find("input")!.value = "code#state";

		const event = submit();

		expect(event.preventDefault).toHaveBeenCalledOnce();
		expect(login.finish).toHaveBeenCalledExactlyOnceWith("code#state");
		await vi.waitFor(() => expect(ui.open).toBe(false));
		expect(login.report).not.toHaveBeenCalled();
	});

	it("reports a rejected login code and keeps the dialog open to paste again", async () => {
		const error = new Error("The login code is invalid.");
		const login = actions({ finish: vi.fn(() => Promise.reject(error)) });
		await loginInBrowser(app, login);

		submit();

		await vi.waitFor(() => expect(login.report).toHaveBeenCalledExactlyOnceWith(error));
		expect(ui.open).toBe(true);
		expect(find("button")?.disabled).toBe(false);
	});

	it("does not render a login link after the modal is closed during preparation", async () => {
		let resolve!: (url: string) => void;
		const pending = new Promise<string>((done) => {
			resolve = done;
		});
		const preparation = loginInBrowser(app, actions({ prepare: () => pending }));
		ui.close();
		resolve(url);
		await preparation;
		expect(ui.elements).toEqual([]);
		expect(window.open).not.toHaveBeenCalled();
	});

	it("closes the progress view and propagates preparation errors for the controller to report", async () => {
		const error = new Error("Registration failed");
		await expect(
			loginInBrowser(app, actions({ prepare: () => Promise.reject(error) })),
		).rejects.toBe(error);
		expect(ui.elements).toEqual([]);
		expect(window.open).not.toHaveBeenCalled();
	});
});
