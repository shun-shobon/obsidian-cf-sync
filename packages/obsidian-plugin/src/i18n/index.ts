import { setSyncLanguage } from "@cf-sync/sync-core/i18n/index";
import type { SyncLanguage } from "@cf-sync/sync-core/i18n/index";
import { createInstance } from "i18next";

import { enErrors, jaErrors, koErrors } from "./errors";
// oxlint-disable-next-line import/no-empty-named-blocks, unicorn/require-module-specifiers -- i18next.d.tsの型拡張を読み込むための型専用import
import type {} from "./i18next";
import { enUI, jaUI, koUI } from "./ui";

export const resources = {
	en: { plugin: { ui: enUI, errors: enErrors } },
	ja: { plugin: { ui: jaUI, errors: jaErrors } },
	ko: { plugin: { ui: koUI, errors: koErrors } },
} as const;

const i18n = createInstance();

void i18n.init({
	resources,
	lng: "en",
	supportedLngs: ["en", "ja", "ko"],
	defaultNS: "plugin",
	ns: ["plugin"],
	initAsync: false,
	fallbackLng: false,
	interpolation: { escapeValue: false },
});

export const t = i18n.getFixedT(null, "plugin");

export function setLanguage(code: string): void {
	const base = code.toLowerCase().split("-")[0];
	let language: SyncLanguage = "en";

	if (isLanguage(base)) {
		language = base;
	}

	void i18n.changeLanguage(language);
	setSyncLanguage(language);
}

function isLanguage(value: string | undefined): value is SyncLanguage {
	return value !== undefined && Object.hasOwn(resources, value);
}
