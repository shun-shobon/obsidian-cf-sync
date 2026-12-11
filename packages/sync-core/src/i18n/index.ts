import { createInstance } from "i18next";

import { enErrors, jaErrors, koErrors } from "./errors";
// oxlint-disable-next-line import/no-empty-named-blocks, unicorn/require-module-specifiers -- i18next.d.tsの型拡張を読み込むための型専用import
import type {} from "./i18next";
import { enSync, jaSync, koSync } from "./sync";

export const resources = {
	en: { syncCore: { errors: enErrors, sync: enSync } },
	ja: { syncCore: { errors: jaErrors, sync: jaSync } },
	ko: { syncCore: { errors: koErrors, sync: koSync } },
} as const;
const i18n = createInstance();
void i18n.init({
	resources,
	lng: "en",
	supportedLngs: ["en", "ja", "ko"],
	defaultNS: "syncCore",
	ns: ["syncCore"],
	initAsync: false,
	fallbackLng: false,
	interpolation: { escapeValue: false },
});
export const t = i18n.getFixedT(null, "syncCore");
export type SyncLanguage = keyof typeof resources;

export function setSyncLanguage(language: SyncLanguage): void {
	void i18n.changeLanguage(language);
}
