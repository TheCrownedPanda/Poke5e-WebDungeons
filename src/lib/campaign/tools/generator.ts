/**
 * Encounter generation logic.
 *
 * Ported from TheCrownedPanda/Pokemon5e-Tools-Module scripts/generator.js (ISC License, Copyright (c) 2026 TheCrownedPanda),
 * which itself is ported from Auroratide/poke5e (ISC License, Copyright (c) 2021 Timothy Foster).
 * Kept as close to the module as possible; only change: Poke5e 2024 XP rules only (owner's choice), so the 2018 table is gone.
 * Pure functions only.
 */
import type { SpeciesData } from "../gameData"

export type EncounterSpecies = {
	id: string,
	name: string,
	type: string[],
	sr: number,
	minLevel: number,
	biomes: string[],
	native: string,
	regions: string[],
	/** Shiny artwork path, or null when none exists (shinies impossible). */
	shiny: string | null,
	/** Poke5e's unofficial Fakémon: no known habitat, so they live anywhere. */
	fk?: boolean,
	custom?: boolean,
}

export type Player = { level: number, numberOfPokemon: number }
export type Difficulty = "low" | "moderate" | "high"
export type EncounterGroup = { species: EncounterSpecies, level: number, count: number, exp: number, pinned?: boolean, shiny?: number }
export type Pin = { species: EncounterSpecies, level: number | null, count?: number, shiny?: boolean }
export type Random = () => number

export const DIFFICULTY_MULTIPLIERS: Record<Difficulty, number> = { low: 1, moderate: 1.5, high: 2 }
export const ENCOUNTER_SIZE_LIMIT = 20
export const REGIONS = ["Kanto", "Johto", "Hoenn", "Sinnoh", "Hisui", "Unova", "Kalos", "Alola", "Galar", "Paldea"]
export const TYPES = ["bug", "dark", "dragon", "electric", "fairy", "fighting", "fire", "flying", "ghost", "grass", "ground", "ice", "normal", "poison", "psychic", "rock", "steel", "water"]
/** Poke5e's unofficial Fakémon (static/unofficial). */
export const FAKEMON_IDS = ["rookite", "belseraph", "droideon", "brawleon", "specteon", "toxeon", "minereon", "aereon", "pesteon", "terreon", "drakeon", "eeveon"]

const clampLevel = (level: number, minLevel = 1) => Math.min(20, Math.max(minLevel ?? 1, level))

/** Builds the module's species.json entry from Poke5e's pokemon.json data. */
export function toEncounterSpecies(s: SpeciesData): EncounterSpecies {
	const fk = FAKEMON_IDS.includes(s.id)
	return {
		id: s.id, name: s.name, type: s.type, sr: s.sr, minLevel: s.minLevel,
		biomes: s.habitat?.biomes ?? [], native: s.habitat?.nativeRegion ?? "", regions: s.habitat?.regions ?? [],
		shiny: fk ? null : (s.media.mainShiny ?? s.media.spriteShiny ?? null),
		...(fk ? { fk: true } : {}),
		// DM-made species with no habitat set live anywhere, like Fakémon (but are always included).
		...(s.custom && !s.habitat?.biomes?.length ? { custom: true } : {}),
	}
}

/** Poke5e 2024 formula. */
export function experienceAwarded(level: number, sr: number): number {
	return 200 * level * sr
}

/** XP budget for the party and chosen difficulty. */
export function experienceBudget(players: Player[], difficulty: Difficulty): number {
	const totalLevels = players.reduce((sum, p) => sum + p.level, 0)
	const extra = players.reduce((acc, p) => acc + (p.numberOfPokemon > 1 ? (p.numberOfPokemon - 1) * 0.1 : 0), 0)
	return Math.round(totalLevels * 50 * (1 + extra) * (DIFFICULTY_MULTIPLIERS[difficulty] ?? 1))
}

/** Labels how hard an encounter with `currentExp` is, relative to the budget picked on the form. */
export function encounterDifficulty(currentExp: number, budget: number, difficulty: Difficulty): { label: string, color: string } {
	const ratio = budget > 0 ? (currentExp / budget) * (DIFFICULTY_MULTIPLIERS[difficulty] ?? 1) : 0
	if (ratio < 0.9) return { label: "Trivial", color: "#9e9e9e" }
	if (ratio <= 1.15) return { label: "Low", color: "#4caf50" }
	if (ratio <= 1.5) return { label: "Moderate", color: "#ff9800" }
	if (ratio <= 2) return { label: "High", color: "#f44336" }
	return { label: "Deadly", color: "#7b1fa2" }
}

export type PoolFilter = {
	biome?: string, type?: string, regionType?: "native" | "found in", regionName?: string, minSr?: number | null, maxSr?: number | null,
}

/** Filters the species list the same way the poke5e.app encounter tool does. */
export function filterPool(species: EncounterSpecies[], { biome = "", type = "", regionType = "native", regionName = "", minSr = null, maxSr = null }: PoolFilter = {}): EncounterSpecies[] {
	const region = regionName.trim().toLowerCase()
	return species.filter((s) => {
		// Fakemon have no known habitat, so they are treated as living anywhere (only SR and type can filter them out).
		const unknownHabitat = !!(s.fk || s.custom)
		if (minSr != null && s.sr < minSr) return false
		if (maxSr != null && s.sr > maxSr) return false
		if (biome && !unknownHabitat && !s.biomes.includes(biome)) return false
		if (type && !s.type.includes(type)) return false
		if (region && !unknownHabitat) {
			if (regionType === "native") { if ((s.native ?? "").toLowerCase() !== region) return false }
			else if (!s.regions.some((r) => r.toLowerCase() === region)) return false
		}
		return true
	})
}

/**
 * Rolls an encounter. Returns [{ species, level, count, exp }] where `exp` is XP for one Pokémon.
 * Same algorithm as poke5e.app: keep picking random species at random levels until the XP budget
 * (or the Pokémon limit) is used up.
 */
export function generateEncounter({ pool, targetExp, pokemonLimit = Infinity, maxLevel = 20, random = Math.random, pinned = [] }: {
	pool: EncounterSpecies[], targetExp: number, pokemonLimit?: number, maxLevel?: number, random?: Random, pinned?: Pin[],
}): EncounterGroup[] {
	const result: EncounterGroup[] = []
	let currentExp = 0, currentCount = 0, attempts = 0

	// Guaranteed Pokémon come first and use up part of the XP budget; the rest is rolled around them.
	for (const pin of pinned) {
		const level = clampLevel(pin.level ?? Math.floor(random() * maxLevel) + 1, pin.species.minLevel)
		const exp = experienceAwarded(level, pin.species.sr)
		const count = Math.max(1, pin.count ?? 1)
		result.push({ species: pin.species, level, count, exp, pinned: true, shiny: pin.shiny && pin.species.shiny ? count : 0 })
		currentExp += (Number.isNaN(exp) ? 0 : exp) * count
		currentCount += count
	}
	const MAX_ATTEMPTS = 500

	while (attempts < MAX_ATTEMPTS) {
		attempts++
		if (currentCount >= pokemonLimit) break
		const remaining = targetExp - currentExp
		if (remaining <= 0) break

		const choices = pool.map((species) => {
			const level = Math.max(species.minLevel, Math.floor(random() * maxLevel) + 1)
			return { species, level, exp: experienceAwarded(level, species.sr) }
		}).filter((c) => c.exp <= remaining)
		if (choices.length === 0) break

		let chosen
		if (pokemonLimit < Infinity) {
			const perPokemon = remaining / (pokemonLimit - currentCount)
			choices.sort((a, b) => Math.abs(a.exp - perPokemon) - Math.abs(b.exp - perPokemon))
			const top = choices.slice(0, 3)
			chosen = top[Math.floor(random() * top.length)]
		} else {
			chosen = choices[Math.floor(random() * choices.length)]
		}

		currentExp += chosen.exp
		currentCount += 1
		const existing = result.find((r) => !r.pinned && r.species.id === chosen.species.id)
		if (existing) existing.count += 1
		else result.push({ species: chosen.species, level: chosen.level, count: 1, exp: chosen.exp })
	}
	return result
}

/** Species Rating values, used for the rarity filter. */
export const SR_VALUES = [0.125, 0.25, 0.5, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15]
export const srLabel = (sr: number) => ({ 0.125: "⅛", 0.25: "¼", 0.5: "½" } as Record<number, string>)[sr] ?? String(sr)

/** Strongest species first, then alphabetical. */
export function sortEncounter(encounter: EncounterGroup[]): EncounterGroup[] {
	return encounter.sort((a, b) => b.species.sr - a.species.sr || a.species.name.localeCompare(b.species.name))
}

/** Each Pokémon independently has a 1-in-`odds` chance to be shiny (odds <= 0 turns shinies off). Sets `shiny` on every group. */
export function rollShinies(encounter: EncounterGroup[], odds: number, random: Random = Math.random): EncounterGroup[] {
	for (const group of encounter) {
		if (group.pinned) continue // guaranteed Pokémon keep exactly the shiny setting you chose
		group.shiny = 0
		if (!group.species.shiny) continue // no shiny artwork exists for this species (fakemon)
		if (odds > 0) for (let i = 0; i < group.count; i++) if (random() * odds < 1) group.shiny++
	}
	return encounter
}

/** Turns one more random non-shiny Pokémon into a shiny. Returns false if they all already are. */
export function makeOneShiny(encounter: EncounterGroup[], random: Random = Math.random): boolean {
	const candidates = encounter.filter((group) => group.species.shiny).flatMap((group) => Array(group.count - (group.shiny ?? 0)).fill(group) as EncounterGroup[])
	if (!candidates.length) return false
	const group = candidates[Math.floor(random() * candidates.length)]
	group.shiny = (group.shiny ?? 0) + 1
	return true
}

export const totalShinies = (encounter: EncounterGroup[]) => encounter.reduce((sum, e) => sum + (e.shiny ?? 0), 0)

export function totalExperience(encounter: EncounterGroup[]): number {
	return encounter.reduce((sum, e) => sum + (Number.isNaN(e.exp) ? 0 : e.exp) * e.count, 0)
}

export function totalCount(encounter: EncounterGroup[]): number {
	return encounter.reduce((sum, e) => sum + e.count, 0)
}
