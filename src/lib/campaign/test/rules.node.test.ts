import { describe, test, expect } from "vitest"
import fs from "node:fs"
import path from "node:path"
import {
	maxHpAtLevel, movesAvailableAtLevel, rollPokemon, catchDc, addCaughtPokemon, movePokemon,
	damageDiceAtLevel, moveSummary, filterPool, hitDieAverage, proficiencyBonus,
} from "../rules"
import type { SpeciesData, MoveData } from "../gameData"
import { DEFAULT_SETTINGS, type Trainer } from "../types"

const root = path.resolve(__dirname, "../../../..")
const species: SpeciesData[] = JSON.parse(fs.readFileSync(path.join(root, "static/data/pokemon.json"), "utf8")).items
const moves: MoveData[] = JSON.parse(fs.readFileSync(path.join(root, "static/data/moves.json"), "utf8")).moves
const S = (id: string) => species.find((s) => s.id === id)!
const M = (id: string) => moves.find((m) => m.id === id)!

/** Deterministic RNG for repeatable rolls. */
const seeded = (seed = 1) => () => (seed = (seed * 16807) % 2147483647) / 2147483647

const emptyTrainer = (): Trainer => ({
	id: "t", name: "Red", level: 1, exp: 0, money: 0, party: [], boxes: [{ name: "Box 1", pokemon: [] }],
	pokemon: {}, inventory: [], pokedex: { seen: [], caught: [] },
})

describe("HP by level (matches DynamicLeveler)", () => {
	test("hit die average", () => {
		expect(hitDieAverage("d6")).toBe(4)
		expect(hitDieAverage("d8")).toBe(5)
		expect(hitDieAverage("d12")).toBe(7)
	})
	test("bulbasaur: 17 HP at min level 1, +5 per level (d6 avg 4 + CON +1)", () => {
		expect(maxHpAtLevel(S("bulbasaur"), 1)).toBe(17)
		expect(maxHpAtLevel(S("bulbasaur"), 5)).toBe(17 + 4 * 5)
	})
	test("never below 8", () => {
		expect(maxHpAtLevel({ ...S("bulbasaur"), hp: 5, minLevel: 5 }, 1)).toBe(8)
	})
})

describe("moves", () => {
	test("bulbasaur level 2 knows start + level2 moves only", () => {
		expect(movesAvailableAtLevel(S("bulbasaur"), 2).sort()).toEqual(["growl", "leech-seed", "tackle", "vine-whip"])
	})
	test("damage dice scale with level", () => {
		expect(damageDiceAtLevel(M("tackle"), 1)).toBe("1d6")
		expect(damageDiceAtLevel(M("tackle"), 9)).toBe("1d10")
		expect(damageDiceAtLevel(M("tackle"), 20)).toBe("5d4")
		expect(damageDiceAtLevel(M("growl"), 5)).toBeNull()
	})
	test("summary uses best power attribute + proficiency", () => {
		const p = rollPokemon(S("bulbasaur"), 1, { rng: seeded() })
		const s = moveSummary(M("tackle"), { ...p, moves: [{ moveId: "tackle", ppUsed: 3 }] })
		expect(proficiencyBonus(1)).toBe(2)
		expect(s.toHit).toBe(1 + 2) // STR 13 / DEX 12 -> +1
		expect(s.damage).toBe("1d6 + 1")
		expect(s.ppLeft).toBe(17)
	})
})

describe("rollPokemon", () => {
	test("clamps to min level, fills HP, up to 4 legal moves, non-hidden ability", () => {
		const p = rollPokemon(S("ivysaur"), 1, { rng: seeded(7) })
		expect(p.level).toBe(S("ivysaur").minLevel)
		expect(p.hp.current).toBe(p.hp.max)
		expect(p.moves.length).toBeLessThanOrEqual(4)
		const legal = movesAvailableAtLevel(S("ivysaur"), p.level)
		p.moves.forEach((m) => expect(legal).toContain(m.moveId))
		expect(S("ivysaur").abilities.find((a) => a.id === p.abilityId)?.hidden).toBe(false)
	})
	test("shiny odds 1 means always shiny", () => {
		expect(rollPokemon(S("pikachu"), 3, { shinyOdds: 1 }).shiny).toBe(true)
	})
})

describe("catch DC (matches CatchDc tests)", () => {
	test("2024: fractional SR at full HP", () => {
		expect(catchDc({ level: 1, hp: { current: 100, max: 100 } }, 0.5, "2024")).toBe(11)
	})
	test("2024: bloodied and near fainting", () => {
		expect(catchDc({ level: 1, hp: { current: 49, max: 100 } }, 0.5, "2024")).toBe(6)
		expect(catchDc({ level: 1, hp: { current: 5, max: 100 } }, 0.5, "2024")).toBe(1)
	})
	test("2018: adds current HP / 10", () => {
		expect(catchDc({ level: 1, hp: { current: 49, max: 100 } }, 0.5, "2018")).toBe(15)
	})
})

describe("party and PC", () => {
	test("caught Pokémon fill party to 6, then go to the PC", () => {
		let t = emptyTrainer()
		const places: string[] = []
		for (let i = 0; i < 8; i++) {
			const r = addCaughtPokemon(t, rollPokemon(S("pidgey"), 2, { rng: seeded(i + 1) }), DEFAULT_SETTINGS)
			t = r.trainer
			places.push(r.placedIn)
		}
		expect(t.party.length).toBe(6)
		expect(t.boxes[0].pokemon.length).toBe(2)
		expect(places.slice(6)).toEqual(["Box 1", "Box 1"])
		expect(t.pokedex.caught).toEqual(["pidgey"])
	})
	test("full box opens a new one", () => {
		let t = emptyTrainer()
		const settings = { ...DEFAULT_SETTINGS, partySize: 1, boxSize: 1 }
		for (let i = 0; i < 3; i++) t = addCaughtPokemon(t, rollPokemon(S("rattata"), 1, { rng: seeded(i + 9) }), settings).trainer
		expect(t.boxes.map((b) => b.pokemon.length)).toEqual([1, 1])
	})
	test("move between party and PC, keep order, block empty or overfull party", () => {
		let t = emptyTrainer()
		for (let i = 0; i < 7; i++) t = addCaughtPokemon(t, rollPokemon(S("zubat"), 3, { rng: seeded(i + 20) }), DEFAULT_SETTINGS).trainer
		const boxed = t.boxes[0].pokemon[0]
		expect(() => movePokemon(t, boxed, { area: "party" }, 0, DEFAULT_SETTINGS)).toThrow(/full/)
		const first = t.party[0]
		t = movePokemon(t, first, { area: "box", box: 0 }, 0, DEFAULT_SETTINGS)
		t = movePokemon(t, boxed, { area: "party" }, 0, DEFAULT_SETTINGS)
		expect(t.party[0]).toBe(boxed)
		expect(t.boxes[0].pokemon).toEqual([first])
		let solo = emptyTrainer()
		solo = addCaughtPokemon(solo, rollPokemon(S("zubat"), 3), DEFAULT_SETTINGS).trainer
		expect(() => movePokemon(solo, solo.party[0], { area: "box", box: 0 }, null, DEFAULT_SETTINGS)).toThrow(/at least one/)
	})
})

describe("encounter pool", () => {
	test("filters by biome and SR", () => {
		const pool = filterPool(species, { biome: "cave", maxSr: 1 })
		expect(pool.length).toBeGreaterThan(0)
		pool.forEach((s) => {
			expect(s.habitat?.biomes).toContain("cave")
			expect(s.sr).toBeLessThanOrEqual(1)
		})
	})
})
