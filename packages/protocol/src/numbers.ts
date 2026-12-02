import * as v from "valibot";

export const nonNegativeIntegerSchema = v.pipe(v.number(), v.safeInteger(), v.minValue(0));
