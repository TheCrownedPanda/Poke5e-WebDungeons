// Turns generator output into real Pokémon instances, and builds NPC trainer teams.
// Level scaling follows the Tools module's scaling.js (itself mirroring poke5e.app): HP grows with level using the
// average hit die, up to 4 random moves the species knows at that level (all of them if 4 or fewer), one random
// non-hidden ability. That is exactly rules.rollPokemon.
import type { SpeciesData } from "../gameData"
import { pick, rollPokemon, type Rng } from "../rules"
import type { OwnedPokemon } from "../types"
import type { EncounterGroup } from "./generator"

/** One Pokémon per individual in the encounter; the group's shiny count decides which ones are shiny. */
export function buildEncounterPokemon(groups: EncounterGroup[], species: (id: string) => SpeciesData | undefined, rng: Rng = Math.random): OwnedPokemon[] {
	const out: OwnedPokemon[] = []
	for (const g of groups) {
		const sp = species(g.species.id)
		if (!sp) continue
		for (let i = 0; i < g.count; i++) {
			const p = rollPokemon(sp, g.level, { rng, shinyOdds: 0 })
			out.push({ ...p, shiny: i < (g.shiny ?? 0) })
		}
	}
	return out
}

export type NpcTrainerOptions = {
	name: string,
	/** Optional specialty type (gym leaders and type specialists); "" for any. */
	specialty: string,
	/** Archetype theme: species of any of these types (overrides specialty when set) */
	types?: string[],
	/** Archetype favourites, tried first when they fit the level range */
	signature?: string[],
	/** Archetype strength cap (species SR) */
	maxSr?: number,
	teamSize: number,
	minLevel: number,
	maxLevel: number,
	/** Optional habitat theme. */
	biome: string,
	shinyOdds: number,
}

export type NpcTeam = { pokemon: OwnedPokemon[], strongestLevel: number, prizeDice: string }

/**
 * Builds an NPC trainer's team. Poke5e 2024 encounter rules: trainers' Pokémon are usually stronger than wild ones and may
 * have evolved with the trainer, so species are only limited by their minimum level fitting the level range.
 */
export function buildNpcTeam(all: SpeciesData[], o: NpcTrainerOptions, rng: Rng = Math.random): NpcTeam {
	const lo = Math.max(1, Math.min(o.minLevel, o.maxLevel))
	const hi = Math.min(20, Math.max(o.minLevel, o.maxLevel))
	let pool = all.filter((s) => s.minLevel <= hi && !s.media.main?.startsWith("/unofficial"))
	if (o.maxSr != null) pool = pool.filter((s) => s.sr <= o.maxSr!)
	const types = (o.types ?? []).filter(Boolean)
	if (o.specialty) pool = pool.filter((s) => s.type.includes(o.specialty))
	else if (types.length) pool = pool.filter((s) => s.type.some((t) => types.includes(t)))
	const favourites = pool.filter((s) => (o.signature ?? []).includes(s.id))
	if (o.biome) {
		const themed = pool.filter((s) => s.habitat?.biomes.includes(o.biome))
		if (themed.length) pool = themed
	}
	const pokemon: OwnedPokemon[] = []
	for (let i = 0; i < Math.max(1, Math.min(6, o.teamSize)) && pool.length; i++) {
		const sp = favourites.length && rng() < 0.6 ? pick(favourites, rng) : pick(pool, rng)
		const level = Math.max(sp.minLevel, lo + Math.floor(rng() * (hi - lo + 1)))
		pokemon.push(rollPokemon(sp, Math.min(20, level), { rng, shinyOdds: o.shinyOdds }))
	}
	const strongestLevel = Math.max(0, ...pokemon.map((p) => p.level))
	return { pokemon, strongestLevel, prizeDice: `${strongestLevel}d4 × 100` }
}

/** Poke5e 2024 "Awarding Money": (level of the trainer's strongest Pokémon)d4 × 100 pokédollars. */
export function rollPrizeMoney(strongestLevel: number, rng: Rng = Math.random): number {
	let total = 0
	for (let i = 0; i < strongestLevel; i++) total += 1 + Math.floor(rng() * 4)
	return total * 100
}
