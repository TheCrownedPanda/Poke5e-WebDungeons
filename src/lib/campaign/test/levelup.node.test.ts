// Worked examples from the Poke5e 2024 rules (src/routes/rules/pokemon-leveling/2024).
import { describe, expect, test } from "vitest"
import fs from "node:fs"
import path from "node:path"
import type { SpeciesData } from "../gameData"
import {
	applyLevelUp, asiPoints, canLevelUp, defaultChoices, evolutionOptions, expNeeded, hpGain, levelFeatures, lineStages,
	type EvolutionData,
} from "../levelup"
import type { OwnedPokemon } from "../types"

const root = path.resolve(__dirname, "../../../..")
const species: SpeciesData[] = JSON.parse(fs.readFileSync(path.join(root, "static/data/pokemon.json"), "utf8")).items
const evolutions: EvolutionData[] = JSON.parse(fs.readFileSync(path.join(root, "static/data/evolution.json"), "utf8")).items
const S = (id: string) => species.find((s) => s.id === id)
const ctx = { species: S, evolutions }

const eevee7: OwnedPokemon = {
	id: "e", speciesId: "eevee", nickname: null, level: 7, exp: expNeeded(8),
	hp: { current: 40, max: 40 }, attributes: { str: 13, dex: 14, con: 11, int: 6, wis: 11, cha: 12 },
	nature: "Hardy", abilityId: "run-away", moves: [{ moveId: "tackle", ppUsed: 3 }, { moveId: "growl", ppUsed: 0 }],
	heldItemId: null, status: [], shiny: false,
}

describe("level table (2024)", () => {
	test("features by level", () => {
		expect(levelFeatures(2).newMoves).toBe(true)
		expect(levelFeatures(4).asi).toBe(true)
		expect(levelFeatures(10)).toMatchObject({ newMoves: true, damageIncrease: true })
		expect(levelFeatures(20)).toMatchObject({ asi: true, peakPower: true })
		expect(levelFeatures(3)).toEqual({ newMoves: false, asi: false, damageIncrease: false, peakPower: false })
	})
	test("XP thresholds", () => {
		expect(expNeeded(2)).toBe(200)
		expect(expNeeded(8)).toBe(30000)
		expect(canLevelUp({ level: 7, exp: 29999 })).toBe(false)
		expect(canLevelUp({ level: 7, exp: 30000 })).toBe(true)
		expect(canLevelUp({ level: 20, exp: 999999 })).toBe(false)
	})
	test("ASI points by evolution line: 1 stage 4, 2 stages 3, 3 stages 2", () => {
		expect(lineStages("tauros", evolutions)).toBe(1)
		expect(asiPoints("tauros", evolutions)).toBe(4)
		expect(asiPoints("espeon", evolutions)).toBe(3)
		expect(asiPoints("eevee", evolutions)).toBe(3)
		expect(asiPoints("ivysaur", evolutions)).toBe(2)
	})
})

describe("worked example: Eevee (Lv 7) evolves into Espeon at level 8", () => {
	test("Espeon is offered at level 8 (with its other conditions listed)", () => {
		const opts = evolutionOptions("eevee", 8, evolutions)
		expect(opts.map((o) => o.evolution.to)).toContain("espeon")
		expect(evolutionOptions("eevee", 7, evolutions).map((o) => o.evolution.to)).not.toContain("espeon")
	})

	test("matches the rules page: HP 70, 18/12/8/17/16, Synchronize", () => {
		const espeon = S("espeon")!
		const choices = { ...defaultChoices(eevee7, espeon) }
		// 14 evolution points (DEX +4, CON +1, INT +2, WIS +4, CHA +3) + 3 level-8 ASI points (WIS +2, CHA +1)
		choices.attributes = { str: 13, dex: 18, con: 12, int: 8, wis: 17, cha: 16 }
		const r = applyLevelUp(eevee7, choices, ctx)
		expect(r.errors).toEqual([])
		expect(r.asiAvailable).toBe(17)
		expect(r.asiSpent).toBe(17)
		// 40 + 16 (2 × level 8) + 7 (CON mod +1, retroactive over 7 levels) + 6 (d10 average) + 1 (CON) = 70
		expect(r.pokemon.hp.max).toBe(70)
		expect(r.pokemon.abilityId).toBe("synchronize")
		expect(r.pokemon.speciesId).toBe("espeon")
		expect(r.pokemon.level).toBe(8)
		expect(r.pokemon.moves.find((m) => m.moveId === "tackle")?.ppUsed).toBe(3) // known moves are kept
	})

	test("a real hit die roll replaces the average; out-of-range rolls are rejected", () => {
		const espeon = S("espeon")!
		const choices = { ...defaultChoices(eevee7, espeon), attributes: { str: 13, dex: 18, con: 12, int: 8, wis: 17, cha: 16 }, hpRoll: 9 }
		expect(applyLevelUp(eevee7, choices, ctx).pokemon.hp.max).toBe(40 + 16 + 7 + 9 + 1)
		expect(applyLevelUp(eevee7, { ...choices, hpRoll: 11 }, ctx).errors.join()).toMatch(/1–10/)
		expect(hpGain(eevee7, espeon, choices.attributes, true).max).toBe(10 + 1 + 7 + 16)
	})

	test("too many points, scores over 20, and keeping a lost ability are rejected", () => {
		const espeon = S("espeon")!
		const base = defaultChoices(eevee7, espeon)
		expect(applyLevelUp(eevee7, { ...base, attributes: { ...eevee7.attributes, dex: 32 } }, ctx).errors.join()).toMatch(/above 20|Only 17/)
		expect(applyLevelUp(eevee7, { ...base, abilityId: "run-away" }, ctx).errors.join()).toMatch(/abilities/)
	})
})

describe("moves", () => {
	const bulba5: OwnedPokemon = {
		...eevee7, speciesId: "bulbasaur", level: 5, exp: expNeeded(6), abilityId: "overgrow",
		attributes: { str: 13, dex: 12, con: 12, int: 6, wis: 10, cha: 10 },
		moves: [{ moveId: "tackle", ppUsed: 0 }, { moveId: "growl", ppUsed: 0 }, { moveId: "vine-whip", ppUsed: 0 }, { moveId: "leech-seed", ppUsed: 0 }],
	}
	test("swap one move for a level-6 move", () => {
		const choices = { ...defaultChoices(bulba5, S("bulbasaur")!), moves: [{ moveId: "razor-leaf", ppUsed: 0 }, ...bulba5.moves.slice(1)] }
		expect(applyLevelUp(bulba5, choices, ctx).errors).toEqual([])
	})
	test("can't swap two moves, or learn a later move", () => {
		const two = { ...defaultChoices(bulba5, S("bulbasaur")!), moves: [{ moveId: "razor-leaf", ppUsed: 0 }, { moveId: "take-down", ppUsed: 0 }, ...bulba5.moves.slice(2)] }
		expect(applyLevelUp(bulba5, two, ctx).errors.join()).toMatch(/one move/)
		const later = { ...defaultChoices(bulba5, S("bulbasaur")!), moves: [{ moveId: "seed-bomb", ppUsed: 0 }, ...bulba5.moves.slice(1)] }
		expect(applyLevelUp(bulba5, later, ctx).errors.join()).toMatch(/can't learn seed-bomb/)
	})
	test("non-ASI level can't raise scores; abilities don't change without evolving", () => {
		const r = applyLevelUp(bulba5, { ...defaultChoices(bulba5, S("bulbasaur")!), attributes: { ...bulba5.attributes, str: 14 } }, ctx)
		expect(r.errors.join()).toMatch(/Only 0/)
		const r2 = applyLevelUp(bulba5, { ...defaultChoices(bulba5, S("bulbasaur")!), abilityId: "chlorophyll" }, ctx)
		expect(r2.errors.join()).toMatch(/only change on evolution/)
	})
})
