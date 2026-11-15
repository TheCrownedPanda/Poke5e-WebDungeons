// DM-made custom species (Fakémon). They use the exact shape of Poke5e's species entries (static/data/pokemon.json),
// so every part of the app (party, PC, encounters, generators, level-up, Pokédex) treats them like official species.
// Stored per campaign in public.campaign_species; the server mirrors them into game_species for its rules.
import type { GameData, SpeciesData } from "../gameData"

export type CustomSpecies = SpeciesData & { custom: true }

/** Custom species are numbered from here so they sort after every official Pokémon. */
export const CUSTOM_NUMBER_BASE = 10001
export const MOVE_LEVELS = ["start", "level2", "level6", "level10", "level14", "level18"] as const
export const SIZES = ["tiny", "small", "medium", "large", "huge", "gargantuan"]
export const SR_VALUES = [0.125, 0.25, 0.5, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15]

const slug = (s: string) => s.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 32)

/** New unique id: "custom-<name>-<random>". */
export function newCustomId(name: string, random: () => number = Math.random): string {
	const tail = Array.from({ length: 6 }, () => "abcdefghijklmnopqrstuvwxyz0123456789"[Math.floor(random() * 36)]).join("")
	return `custom-${slug(name) || "species"}-${tail}`
}

export const isCustom = (s: { id: string }) => s.id.startsWith("custom-")

/** Next free Pokédex number for a new custom species. */
export function nextCustomNumber(existing: Iterable<SpeciesData>): number {
	let max = CUSTOM_NUMBER_BASE - 1
	for (const s of existing) if (isCustom(s)) max = Math.max(max, s.number)
	return max + 1
}

/** An empty species with sensible Poke5e defaults (level 1, SR 1, d6 hit die). */
export function blankSpecies(name = "New species"): Omit<CustomSpecies, "id" | "number"> {
	return {
		name, type: ["normal"], size: "small", sr: 1, minLevel: 1, ac: 12, hp: 15, hitDice: "d6",
		speed: [{ type: "walking", value: 30 }],
		attributes: { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 },
		abilities: [], moves: { start: ["tackle"] }, media: {}, habitat: { biomes: [], regions: [] },
		custom: true,
	}
}

/** Starts a custom species from an existing one (official or custom): same stats, moves and art, new name. */
export function cloneAsCustom(base: SpeciesData, name: string): Omit<CustomSpecies, "id" | "number"> {
	const copy = structuredClone(base) as Partial<SpeciesData> & Record<string, unknown>
	delete copy.id
	delete copy.number
	return { ...(copy as Omit<SpeciesData, "id" | "number">), name, custom: true }
}

/** Problems that stop the species from being saved (empty list = OK). */
export function validateSpecies(s: Omit<SpeciesData, "id" | "number">, moves: Map<string, unknown>): string[] {
	const problems: string[] = []
	if (!s.name.trim()) problems.push("Give it a name.")
	if (!s.type.length) problems.push("Pick at least one type.")
	if (s.type.length > 2) problems.push("A species has at most two types.")
	if (!(s.sr > 0)) problems.push("SR must be above 0.")
	if (s.minLevel < 1 || s.minLevel > 20) problems.push("Minimum level must be 1–20.")
	if (s.hp < 1) problems.push("HP must be at least 1.")
	if (!/^d(4|6|8|10|12|20)$/.test(s.hitDice)) problems.push("Hit die must be d4, d6, d8, d10, d12 or d20.")
	for (const [k, v] of Object.entries(s.attributes)) if (!(v >= 1 && v <= 30)) problems.push(`${k.toUpperCase()} must be 1–30.`)
	const unknown = MOVE_LEVELS.flatMap((l) => (s.moves[l] as string[] | undefined) ?? []).filter((m) => !moves.has(m))
	if (unknown.length) problems.push(`Unknown moves: ${[...new Set(unknown)].join(", ")}.`)
	if (!(s.moves.start ?? []).length) problems.push("It needs at least one starting move.")
	return problems
}

/** Returns game data with this campaign's custom species in place of any previously merged ones. */
export function withCustomSpecies(data: GameData, custom: SpeciesData[]): GameData {
	const species = new Map([...data.species].filter(([id]) => !isCustom({ id })))
	for (const s of custom) species.set(s.id, { ...s, custom: true } as SpeciesData)
	return { ...data, species }
}
