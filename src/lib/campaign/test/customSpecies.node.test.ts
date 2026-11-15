import { describe, expect, it } from "vitest"
import fs from "node:fs"
import type { GameData, SpeciesData } from "../gameData"
import { blankSpecies, cloneAsCustom, isCustom, newCustomId, nextCustomNumber, validateSpecies, withCustomSpecies } from "../tools/customSpecies"
import { toEncounterSpecies, filterPool } from "../tools/generator"
import { dexLabel } from "../tools/pokedex"

const pokemon = JSON.parse(fs.readFileSync("static/data/pokemon.json", "utf8")).items as SpeciesData[]
const moves = JSON.parse(fs.readFileSync("static/data/moves.json", "utf8")).moves as { id: string }[]
const moveMap = new Map(moves.map((m) => [m.id, m]))
const bulbasaur = pokemon.find((p) => p.id === "bulbasaur")!

describe("custom species", () => {
	it("makes unique, valid ids", () => {
		const id = newCustomId("Sparkfox Ünova!", () => 0.5)
		expect(id).toMatch(/^custom-[a-z0-9-]+$/)
		expect(id.startsWith("custom-sparkfox-unova-")).toBe(true)
		expect(isCustom({ id })).toBe(true)
		expect(isCustom(bulbasaur)).toBe(false)
	})

	it("numbers custom species after official ones and labels them C01…", () => {
		expect(nextCustomNumber(pokemon)).toBe(10001)
		const a = { ...bulbasaur, id: "custom-a-1", number: 10001, custom: true }
		expect(nextCustomNumber([...pokemon, a])).toBe(10002)
		expect(dexLabel(a)).toBe("C01")
	})

	it("a blank species is valid once it has a start move", () => {
		expect(validateSpecies(blankSpecies("Pebblit"), moveMap)).toEqual([])
		expect(validateSpecies({ ...blankSpecies(""), moves: { start: [] } }, moveMap)).toEqual(["Give it a name.", "It needs at least one starting move."])
	})

	it("rejects unknown moves, bad hit dice and three types", () => {
		const s = { ...blankSpecies("X"), type: ["fire", "water", "grass"], hitDice: "d7", moves: { start: ["not-a-move"] } }
		const p = validateSpecies(s, moveMap)
		expect(p).toContain("A species has at most two types.")
		expect(p).toContain("Hit die must be d4, d6, d8, d10, d12 or d20.")
		expect(p).toContain("Unknown moves: not-a-move.")
	})

	it("cloning keeps stats and moves but drops the identity", () => {
		const c = cloneAsCustom(bulbasaur, "Bulba-variant")
		expect(c.name).toBe("Bulba-variant")
		expect(c.attributes).toEqual(bulbasaur.attributes)
		expect(c.moves.start).toEqual(bulbasaur.moves.start)
		expect("id" in c).toBe(false)
		expect(c.custom).toBe(true)
		c.moves.start.push("x")
		expect(bulbasaur.moves.start).not.toContain("x")
	})

	it("merging replaces the previous campaign's custom species", () => {
		const data = { species: new Map(pokemon.map((p) => [p.id, p])) } as GameData
		const a = { ...bulbasaur, id: "custom-a-1", number: 10001 }
		const merged = withCustomSpecies(data, [a])
		expect(merged.species.get("custom-a-1")?.custom).toBe(true)
		expect(merged.species.size).toBe(pokemon.length + 1)
		const other = withCustomSpecies(merged, [{ ...a, id: "custom-b-1" }])
		expect(other.species.has("custom-a-1")).toBe(false)
		expect(other.species.has("custom-b-1")).toBe(true)
		expect(data.species.has("custom-a-1")).toBe(false) // the shared cache is untouched
	})

	it("encounter pools: no habitat = anywhere; with habitat = only there", () => {
		const anywhere = toEncounterSpecies({ ...bulbasaur, id: "custom-a-1", custom: true, habitat: { biomes: [], regions: [] } })
		const desert = toEncounterSpecies({ ...bulbasaur, id: "custom-b-1", custom: true, habitat: { biomes: ["desert"], regions: [] } })
		expect(filterPool([anywhere, desert], { biome: "forest" }).map((s) => s.id)).toEqual(["custom-a-1"])
		expect(filterPool([anywhere, desert], { biome: "desert" }).map((s) => s.id)).toEqual(["custom-a-1", "custom-b-1"])
	})
})
