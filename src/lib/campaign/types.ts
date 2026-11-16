// Plain data shapes for the campaign layer. These are what gets stored (localStorage now, Supabase from phase 2).
// Species, moves and items are referenced by their Poke5e ids (static/data/*.json); never copied into instances.

export type Attribute = "str" | "dex" | "con" | "int" | "wis" | "cha"
export type Attributes = Record<Attribute, number>
export type StatusCondition = "burned" | "frozen" | "paralyzed" | "poisoned" | "badly-poisoned" | "asleep" | "confused" | "flinching"

export type KnownMove = {
	moveId: string,
	ppUsed: number,
}

export type OwnedPokemon = {
	id: string,
	speciesId: string,
	nickname: string | null,
	level: number,
	exp: number,
	hp: { current: number, max: number },
	attributes: Attributes,
	nature: string,
	abilityId: string,
	moves: KnownMove[],
	heldItemId: string | null,
	status: StatusCondition[],
	shiny: boolean,
	/** Where the Pokémon came from, e.g. "foundry:<actorId>" for idempotent imports. */
	sourceRef?: string,
}

export type InventoryEntry = {
	itemId: string,
	quantity: number,
}

export type Trainer = {
	id: string,
	name: string,
	level: number,
	exp: number,
	money: number,
	/** Ordered Pokémon ids; length never exceeds the campaign's party size. */
	party: string[],
	/** PC boxes, each an ordered list of Pokémon ids. */
	boxes: { name: string, pokemon: string[] }[],
	pokemon: Record<string, OwnedPokemon>,
	inventory: InventoryEntry[],
	pokedex: { seen: string[], caught: string[] },
}

export type EncounterSide = {
	pokemon: OwnedPokemon,
	/** What players may see. The DM always sees everything. */
	revealed: { hp: boolean, level: boolean, moves: boolean },
}

export type Encounter = {
	id: string,
	kind: "wild" | "trainer",
	title: string,
	biome: string | null,
	enemies: EncounterSide[],
	activeEnemy: number,
	/** Id of the player's Pokémon currently out. */
	activePokemonId: string | null,
	log: string[],
	outcome: "ongoing" | "caught" | "fainted" | "fled" | "won"
}

export type CampaignSettings = {
	partySize: number,
	boxSize: number,
	shinyOdds: number,
	/** Tools module setting "Include Fakémon" (off by default). */
	includeFakemon: boolean,
	edition: "2018" | "2024",
	/** Explore (random-path adventures) for players; on unless the DM switches it off */
	explore?: boolean,
	/** biomes players may explore (empty / missing = any) */
	exploreBiomes?: string[],
	/** steps in a journey (missing = no limit) */
	exploreSteps?: number | null,
}

export const DEFAULT_SETTINGS: CampaignSettings = {
	partySize: 6,
	boxSize: 30,
	shinyOdds: 100,
	includeFakemon: false,
	edition: "2024",
}
