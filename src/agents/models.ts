// The models a person offers the orchestrator for its threads: which of them a `spawn` or `update` call names, and how
// the list is written for the orchestrator and edited on the page.

import type { ModelChoice } from "@earendil-works/pi-roam/v1/harness";

/** Whether two choices name the same model, whatever their thinking level. */
export function sameModel(
	a: { readonly provider: string; readonly model: string },
	b: { readonly provider: string; readonly model: string },
): boolean {
	return a.provider === b.provider && a.model === b.model;
}

/**
 * The choice of `pool` a call's `model` argument names (`provider` and `model`; the pool's thinking level is taken), or
 * `undefined` when it names none of them (`null`, left out, another model).
 */
export function fromPool(value: unknown, pool: readonly ModelChoice[]): ModelChoice | undefined {
	if (typeof value !== "object" || value === null) return undefined;
	const { provider, model } = value as { readonly provider?: unknown; readonly model?: unknown };
	if (typeof provider !== "string" || typeof model !== "string") return undefined;
	return pool.find((choice) => sameModel(choice, { provider, model }));
}

/** How a choice of the pool is written for the orchestrator: provider/model at a thinking level. */
export function poolWords(pool: readonly ModelChoice[]): string {
	return pool.map((choice) => `${choice.provider}/${choice.model} (thinking ${choice.thinking})`).join(", ");
}

/** Why a call was refused: the models to choose from. */
export function chooseModelText(pool: readonly ModelChoice[]): string {
	return (
		`projects: the person chose the models threads run on: ${poolWords(pool)}. ` +
		"Give spawn the one that fits the work as `model` (`{ provider, model, thinking }`); a call without one of these, or with another model, is refused."
	);
}

/** `pool` with `choice`: the same model replaced (its thinking level taken), else added at the end. */
export function withModel(pool: readonly ModelChoice[], choice: ModelChoice): ModelChoice[] {
	const at = pool.findIndex((each) => sameModel(each, choice));
	return at === -1 ? [...pool, choice] : pool.with(at, choice);
}

/** `pool` without the model `choice` names. */
export function withoutModel(pool: readonly ModelChoice[], choice: ModelChoice): ModelChoice[] {
	return pool.filter((each) => !sameModel(each, choice));
}

/**
 * What the thread model stored as one choice (or none, version 1 of `thread-model`) reads as in the list (version 2):
 * that one model, or no model.
 */
export function upgradedThreadModels(old: unknown): ModelChoice[] {
	return old === null || old === undefined ? [] : [old as ModelChoice];
}
