import { Modal, Platform } from "obsidian";
import type { App } from "obsidian";

import { t } from "../i18n";

export interface LoginActions {
	prepare: () => Promise<string>;
	finish: (loginCode: string) => Promise<void>;
	report: (error: unknown) => void;
}

class LoginModal extends Modal {
	private closed = false;

	constructor(
		app: App,
		private readonly actions: LoginActions,
	) {
		super(app);
	}

	override onOpen() {
		this.titleEl.setText(t(($) => $.ui.loginInBrowser));
		this.contentEl.createEl("p", { text: t(($) => $.ui.preparingLogin) });
	}

	ready(url: string) {
		if (this.closed) {
			return;
		}

		this.contentEl.empty();
		this.contentEl.createEl("p", { text: t(($) => $.ui.loginReady) });
		const link = this.contentEl.createEl("a", {
			href: url,
			text: t(($) => $.ui.openBrowser),
		});

		link.addEventListener("click", (event) => {
			if (Platform.isDesktopApp) {
				event.preventDefault();
				window.open(url, "_external");
			}
		});

		const form = this.contentEl.createEl("form");
		const input = form.createEl("input", {
			type: "text",
			placeholder: t(($) => $.ui.loginCode),
			attr: { autocomplete: "off", spellcheck: "false" },
		});
		const button = form.createEl("button", {
			type: "submit",
			text: t(($) => $.ui.finishLogin),
		});

		form.addEventListener("submit", (event) => {
			event.preventDefault();
			void this.submit(input.value, button);
		});
	}

	private async submit(loginCode: string, button: HTMLButtonElement) {
		button.disabled = true;

		try {
			await this.actions.finish(loginCode);
			this.close();
		} catch (error) {
			this.actions.report(error);
		} finally {
			button.disabled = false;
		}
	}

	override onClose() {
		this.closed = true;
		this.contentEl.empty();
	}
}

export async function loginInBrowser(app: App, actions: LoginActions): Promise<void> {
	const modal = new LoginModal(app, actions);
	modal.open();

	try {
		modal.ready(await actions.prepare());
	} catch (error) {
		modal.close();
		throw error;
	}
}
