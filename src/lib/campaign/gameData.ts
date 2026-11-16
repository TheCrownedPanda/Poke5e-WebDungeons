import type { EvolutionData } from "./levelup"

// Loads the Poke5e reference data (static/data) into plain lookup maps for the campaign UI.
// The JSON files are the single source of truth; nothing here duplicates them.

export type SpeciesData = {
	id: string,
	name: string,
	number: number,
	type: string[],
	size: string,
	sr: number,
	minLevel: number,
	ac: number,
	hp: number,
	hitDice: string,
	speed: { type: string, value: number }[],
	attributes: Record<"str" | "dex" | "con" | "int" | "wis" | "cha", number>,
	abilities: { id: string, hidden: boolean }[],
	moves: Record<string, string[] | number[]> & { start: string[] },
	media: { main?: string, sprite?: string, mainShiny?: string, spriteShiny?: string },
	habitat?: { biomes: string[], nativeRegion?: string, regions: string[] },
	/** Pokédex text ("The Worm Pokémon. …") */
	description?: string,
	/** DM-made custom species (tools/customSpecies.ts). */
	custom?: boolean,
}

export type MoveData = {
	id: string,
	name: string,
	type: string,
	power: string[] | string,
	pp: number,
	time: string,
	range: string,
	duration: string,
	description: string[],
	damage?: { dice?: Record<string, string>, modifier?: string, type?: string[] },
	attack?: { scope: string },
	save?: { attribute: string[], dc: string },
}

export type ItemData = {
	id: string,
	name: string,
	type: string,
	cost?: number,
	description: string[],
	media?: { sprite?: string },
	/** Foundry compendium folder id (shop/loot categories) and rarity — see scripts/companion/build-item-catalog.mjs */
	folder?: string | null,
	rarity?: string,
	source?: string,
	/** TMs: the move taught */
	move?: string,
}

export type ItemFolder = { id: string, name: string, parent: string | null }

export type GameData = {
	evolutions: EvolutionData[],
	origins: { id: string, name: string, description: string }[],
	itemFolders: ItemFolder[],
	species: Map<string, SpeciesData>,
	moves: Map<string, MoveData>,
	items: Map<string, ItemData>,
	abilities: Map<string, { id: string, name: string, description: string }>,
	biomes: { id: string, name: string }[],
}

let cache: Promise<GameData> | null = null

export function loadGameData(fetcher: typeof fetch = fetch): Promise<GameData> {
	cache ??= (async () => {
		const get = async <T>(path: string): Promise<T> => {
			const res = await fetcher(path)
			if (!res.ok) throw new Error(`Could not load ${path} (${res.status})`)
			return res.json() as Promise<T>
		}
		const [pokemon, moves, items, abilities, biomes, evolution, origins] = await Promise.all([
			get<{ items: SpeciesData[] }>("/data/pokemon.json"),
			get<{ moves: MoveData[] }>("/data/moves.json"),
			get<{ items: ItemData[], folders: ItemFolder[] }>("/data/companion-items.json"),
			get<{ items: { id: string, name: string, description: string }[] }>("/data/abilities.json"),
			get<{ items: { id: string, name: string }[] }>("/data/biomes.json"),
			get<{ items: EvolutionData[] }>("/data/evolution.json"),
			get<{ items: { id: string, name: string, description: string }[] }>("/data/origins.json"),
		])
		return {
			species: new Map(pokemon.items.map((s) => [s.id, s])),
			moves: new Map(moves.moves.map((m) => [m.id, m])),
			items: new Map(items.items.map((i) => [i.id, i])),
			abilities: new Map(abilities.items.map((a) => [a.id, a])),
			biomes: biomes.items,
			evolutions: evolution.items,
			origins: origins.items,
			itemFolders: items.folders,
		}
	})()
	cache.catch(() => { cache = null })
	return cache
}

export function spriteOf(species: SpeciesData | undefined, shiny: boolean): string {
	if (!species) return "/missingno.png"
	return (shiny ? species.media.spriteShiny : species.media.sprite) ?? species.media.sprite ?? species.media.main ?? "/missingno.png"
}
