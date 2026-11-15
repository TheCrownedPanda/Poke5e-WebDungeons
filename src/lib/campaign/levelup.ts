// Pokémon level-up, Poke5e 2024 rules (the owner plays 2024 only). Mirrors the server check in
// supabase/migrations/*_level_up.sql (level_up_pokemon), so the UI can show exactly what the server will accept.
//   Level features: New Moves at 2/6/10/14/18, ASI at 4/8/12/16, Damage Increase at 5/10/17 (automatic, from move data),
//   Peak Power at 20 (another ASI with a higher cap). Each level: HP + hit die roll + CON, retroactive with CON increases.
//   Evolution: + evolution ASI points (≤ 4 into one score), + 2 × level HP, new hit die/AC/types, ability exchange if lost,
//   keeps known moves but learns from the new form's list. ASI points per line: 1 stage 4, 2 stages 3, 3 stages 2.
import { ExperienceNeededPerLevel } from "$lib/poke5e/experience/experience"
import type { SpeciesData } from "./gameData"
import { ATTRIBUTES, hitDieAverage, modifier, movesAvailableAtLevel } from "./rules"
import type { Attribute, Attributes, KnownMove, OwnedPokemon } from "./types"

export type EvolutionData = {
	id: string,
	from: string,
	to: string,
	conditions: { type: string, value: string | number }[],
	effects: { type: string, value: number | string }[],
}

export const expNeeded = (level: number) => ExperienceNeededPerLevel[Math.max(1, Math.min(20, level)) - 1] ?? 0
export const canLevelUp = (p: Pick<OwnedPokemon, "level" | "exp">) => p.level < 20 && p.exp >= expNeeded(p.level + 1)

export function levelFeatures(level: number) {
	return {
		newMoves: [2, 6, 10, 14, 18].includes(level),
		asi: [4, 8, 12, 16, 20].includes(level),
		damageIncrease: [5, 10, 17].includes(level),
		peakPower: level === 20,
	}
}

/** Stages in the species' evolutionary line (Poke5e EvolutionForest.maxStage). */
export function lineStages(speciesId: string, evolutions: EvolutionData[]): number {
	const depth = (id: string, dir: "up" | "down", seen = new Set<string>()): number => {
		if (seen.has(id)) return 0
		seen.add(id)
		const next = evolutions.filter((e) => dir === "up" ? e.to === id : e.from === id).map((e) => dir === "up" ? e.from : e.to)
		return next.length ? 1 + Math.max(...next.map((n) => depth(n, dir, seen))) : 0
	}
	return depth(speciesId, "up") + depth(speciesId, "down") + 1
}

export function asiPoints(speciesId: string, evolutions: EvolutionData[]): number {
	const stages = lineStages(speciesId, evolutions)
	return stages === 1 ? 4 : stages === 2 ? 3 : 2
}

export const evolutionAsi = (e: EvolutionData) => Number(e.effects.find((x) => x.type === "asi")?.value ?? 0)

/** Evolutions whose level condition is met at newLevel; other conditions (items, loyalty, time...) are listed for the table to confirm. */
export function evolutionOptions(speciesId: string, newLevel: number, evolutions: EvolutionData[]) {
	return evolutions
		.filter((e) => e.from === speciesId)
		.filter((e) => e.conditions.every((c) => c.type !== "level" || Number(c.value) <= newLevel))
		.map((e) => ({ evolution: e, otherConditions: e.conditions.filter((c) => c.type !== "level") }))
}

export const scoreCap = (newLevel: number, sr: number) => newLevel === 20 ? (sr >= 15 ? 30 : 22) : 20

/** The most HP the server allows, and the "take the average" amount, for these choices. */
export function hpGain(p: OwnedPokemon, target: SpeciesData, newAttributes: Attributes, evolving: boolean) {
	const conOld = modifier(p.attributes.con)
	const conNew = modifier(newAttributes.con)
	const retro = Math.max(0, conNew - conOld) * p.level
	const evo = evolving ? 2 * (p.level + 1) : 0
	const die = Number(target.hitDice.replace(/^\d*d/, ""))
	return {
		/** add the player's die roll to this */
		fixed: conNew + retro + evo,
		average: hitDieAverage(target.hitDice) + conNew + retro + evo,
		max: die + conNew + retro + evo,
		die,
	}
}

export type LevelUpChoices = {
	/** Species after this level (same id = no evolution). */
	speciesId: string,
	/** The real-dice hit die roll, or null to take the average. */
	hpRoll: number | null,
	attributes: Attributes,
	moves: KnownMove[],
	abilityId: string,
}

export type LevelUpResult = {
	pokemon: OwnedPokemon,
	hpGain: number,
	asiAvailable: number,
	asiSpent: number,
	errors: string[],
}

/** Applies one level of choices and reports every rule they break (empty errors = the server will accept it). */
export function applyLevelUp(
	p: OwnedPokemon, choices: LevelUpChoices,
	ctx: { species: (id: string) => SpeciesData | undefined, evolutions: EvolutionData[] },
): LevelUpResult {
	const errors: string[] = []
	const newLevel = p.level + 1
	const from = ctx.species(p.speciesId)
	const target = ctx.species(choices.speciesId)
	if (!from || !target) return { pokemon: p, hpGain: 0, asiAvailable: 0, asiSpent: 0, errors: ["Unknown species."] }
	if (p.level >= 20) errors.push("Already level 20.")
	const evolving = choices.speciesId !== p.speciesId
	const evo = evolving ? evolutionOptions(p.speciesId, newLevel, ctx.evolutions).find((o) => o.evolution.to === choices.speciesId) : undefined
	if (evolving && !evo) errors.push(`${from.name} can't evolve into ${target.name} at level ${newLevel}.`)

	// Ability scores
	const asiAvailable = (levelFeatures(newLevel).asi ? asiPoints(choices.speciesId, ctx.evolutions) : 0) + (evo ? evolutionAsi(evo.evolution) : 0)
	const cap = scoreCap(newLevel, target.sr)
	let asiSpent = 0
	for (const a of ATTRIBUTES) {
		const delta = choices.attributes[a] - p.attributes[a]
		if (delta < 0) errors.push(`${a.toUpperCase()} can't go down.`)
		if (choices.attributes[a] > Math.max(cap, p.attributes[a])) errors.push(`${a.toUpperCase()} can't go above ${cap}.`)
		asiSpent += Math.max(0, delta)
	}
	if (asiSpent > asiAvailable) errors.push(`Only ${asiAvailable} ability score point${asiAvailable === 1 ? "" : "s"} this level.`)

	// HP
	const hp = hpGain(p, target, choices.attributes, evolving)
	if (choices.hpRoll != null && (choices.hpRoll < 1 || choices.hpRoll > hp.die)) errors.push(`The hit die roll must be 1–${hp.die}.`)
	const gain = Math.max(1, choices.hpRoll == null ? hp.average : choices.hpRoll + hp.fixed)

	// Moves
	const oldIds = p.moves.map((m) => m.moveId)
	const newIds = choices.moves.map((m) => m.moveId)
	const added = newIds.filter((id) => !oldIds.includes(id))
	const removed = oldIds.filter((id) => !newIds.includes(id))
	if (newIds.length > 4) errors.push("A Pokémon can know at most 4 moves.")
	if (added.length > 1 || removed.length > 1) errors.push("You can swap one move per level.")
	const learnable = movesAvailableAtLevel(target, newLevel)
	for (const id of added) if (!learnable.includes(id)) errors.push(`${target.name} can't learn ${id} at level ${newLevel}.`)

	// Ability
	if (!evolving && choices.abilityId !== p.abilityId) errors.push("Abilities only change on evolution.")
	if (evolving) {
		const keeps = target.abilities.some((a) => a.id === p.abilityId)
		if (keeps && choices.abilityId !== p.abilityId) errors.push("It keeps its ability after evolving.")
		if (!keeps && !target.abilities.some((a) => a.id === choices.abilityId && !a.hidden)) errors.push(`Pick one of ${target.name}'s abilities.`)
	}

	const pokemon: OwnedPokemon = {
		...p,
		speciesId: choices.speciesId,
		level: newLevel,
		hp: { max: p.hp.max + gain, current: Math.min(p.hp.max + gain, p.hp.current + gain) },
		attributes: { ...choices.attributes },
		moves: choices.moves.map((m) => ({ moveId: m.moveId, ppUsed: p.moves.find((o) => o.moveId === m.moveId)?.ppUsed ?? 0 })),
		abilityId: choices.abilityId,
	}
	return { pokemon, hpGain: gain, asiAvailable, asiSpent, errors }
}

/** Sensible starting choices for the level-up form. */
export function defaultChoices(p: OwnedPokemon, target: SpeciesData): LevelUpChoices {
	const keeps = target.abilities.some((a) => a.id === p.abilityId)
	return {
		speciesId: target.id,
		hpRoll: null,
		attributes: { ...p.attributes },
		moves: p.moves.map((m) => ({ ...m })),
		abilityId: keeps ? p.abilityId : (target.abilities.find((a) => !a.hidden)?.id ?? p.abilityId),
	}
}

export const addPoint = (attrs: Attributes, a: Attribute, delta: 1 | -1): Attributes => ({ ...attrs, [a]: attrs[a] + delta })

/** Poke5e 2024 trainer class table (src/routes/rules/trainer-class/2024/LevelTable.svelte). */
export const TRAINER_LEVELS_2024: { level: number, pokeslots: number, maxSr: number, features: string[] }[] = [
	{ level: 1, pokeslots: 3, maxSr: 2, features: ["Starter Pokémon", "Specialization"] },
	{ level: 2, pokeslots: 3, maxSr: 2, features: ["Trainer Path"] },
	{ level: 3, pokeslots: 3, maxSr: 5, features: ["Control Upgrade"] },
	{ level: 4, pokeslots: 3, maxSr: 5, features: ["Ability Score Improvement"] },
	{ level: 5, pokeslots: 4, maxSr: 5, features: ["Trainer Path Feature", "Pokéslot"] },
	{ level: 6, pokeslots: 4, maxSr: 8, features: ["Control Upgrade"] },
	{ level: 7, pokeslots: 4, maxSr: 8, features: ["Specialization"] },
	{ level: 8, pokeslots: 4, maxSr: 10, features: ["Ability Score Improvement", "Control Upgrade"] },
	{ level: 9, pokeslots: 4, maxSr: 10, features: ["Trainer Path Feature"] },
	{ level: 10, pokeslots: 5, maxSr: 10, features: ["Trainer's Resolve", "Pokéslot"] },
	{ level: 11, pokeslots: 5, maxSr: 12, features: ["Control Upgrade"] },
	{ level: 12, pokeslots: 5, maxSr: 12, features: ["Ability Score Improvement"] },
	{ level: 13, pokeslots: 5, maxSr: 12, features: ["Pokémon Tracker"] },
	{ level: 14, pokeslots: 5, maxSr: 14, features: ["Control Upgrade"] },
	{ level: 15, pokeslots: 6, maxSr: 14, features: ["Trainer Path Feature", "Pokéslot"] },
	{ level: 16, pokeslots: 6, maxSr: 14, features: ["Ability Score Improvement"] },
	{ level: 17, pokeslots: 6, maxSr: 15, features: ["Control Upgrade"] },
	{ level: 18, pokeslots: 6, maxSr: 15, features: ["Specialization"] },
	{ level: 19, pokeslots: 6, maxSr: 15, features: ["Epic Boon"] },
	{ level: 20, pokeslots: 6, maxSr: 15, features: ["Master Trainer"] },
]
