// Mechanical effects read from Poke5e's item text, so "Use" can apply them. Dice are shown for the player to roll at
// the table; they type the total. Anything without a recognised effect is simply used up (quantity −1).
import type { ItemData } from "./gameData"
import type { StatusCondition } from "./types"

export type ItemEffect = {
	/** e.g. "2d4 + 2" — player rolls; null if no dice */
	healDice: string | null,
	/** fixed HP restored (e.g. Full Restore's 70), or "full" */
	healFixed: number | "full" | null,
	cures: StatusCondition[] | "all",
	revive: boolean,
	/** the item is used on one of your Pokémon */
	targetsPokemon: boolean,
	isBall: boolean,
}

const CURES: [RegExp, StatusCondition[]][] = [
	[/poison/i, ["poisoned", "badly-poisoned"]],
	[/paraly/i, ["paralyzed"]],
	[/burn/i, ["burned"]],
	[/\b(freez|frozen|thaw)/i, ["frozen"]],
	[/\b(sleep|asleep|awake)/i, ["asleep"]],
	[/confus/i, ["confused"]],
]

export function itemEffect(item: ItemData | undefined): ItemEffect {
	const text = (item?.description ?? []).join(" ")
	const dice = text.match(/restores?\s+(\d+d\d+(?:\s*\+\s*\d+)?)\s*HP/i)?.[1] ?? text.match(/(\d+d\d+(?:\s*\+\s*\d+)?)\s*HP/i)?.[1] ?? null
	const fixed = /full HP|all (of its )?HP|fully (heal|restore)/i.test(text) ? "full" as const
		: Number(text.match(/(?:regains?|restores?)\s+(\d+)\s*HP/i)?.[1] ?? NaN)
	const cureAll = /all status conditions|any status condition/i.test(text)
	const cures = cureAll ? "all" as const : /\bcure/i.test(text) ? CURES.filter(([re]) => re.test(text)).flatMap(([, s]) => s) : []
	const revive = /fainted Pokémon|revive/i.test(text) && (item?.type === "medicine")
	const healFixed = fixed === "full" ? "full" : Number.isFinite(fixed) ? fixed as number : null
	return {
		healDice: dice,
		healFixed,
		cures,
		revive,
		targetsPokemon: !!(dice || healFixed || cureAll || (Array.isArray(cures) && cures.length) || revive || item?.type === "medicine" || item?.type === "berry"),
		isBall: item?.type === "pokeball",
	}
}
