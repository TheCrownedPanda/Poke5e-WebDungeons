import { describe, expect, test } from "vitest"
import fs from "node:fs"
import path from "node:path"
import { planImport, matchSpecies, slug, type FoundryExport } from "../foundry/importer"
import type { SpeciesData, MoveData, ItemData } from "../gameData"

const root = path.resolve(__dirname, "../../../..")
const read = (p: string) => JSON.parse(fs.readFileSync(path.join(root, p), "utf8"))
const data = {
	species: new Map((read("static/data/pokemon.json").items as SpeciesData[]).map((s) => [s.id, s])),
	moves: new Map((read("static/data/moves.json").moves as MoveData[]).map((m) => [m.id, m])),
	items: new Map((read("static/data/items.json").items as ItemData[]).map((i) => [i.id, i])),
	abilities: new Map((read("static/data/abilities.json").items as { id: string, name: string }[]).map((a) => [a.id, a])),
	origins: read("static/data/origins.json").items,
}
const fixture: FoundryExport = read("test/fixtures/foundry-export.trimmed.json")

describe("Foundry import mapping (trimmed copy of the real export)", () => {
	const plan = planImport(fixture, data)
	const andrew = plan.players[0]

	test("one player with their trainer and Pokémon", () => {
		expect(plan.players).toHaveLength(1)
		expect(andrew.foundryName).toBe("Andrew")
		expect(andrew.trainer?.name).toBe("Aegis")
		expect(andrew.pokemon.map((p) => p.speciesId).sort()).toEqual(["galarian-zigzagoon", "sprigatito"])
	})

	test("trainer: level, money, sheet, path, origin, inventory by name", () => {
		const t = andrew.trainer!
		expect(t.level).toBe(3)
		expect(t.money).toBe(3830)
		expect(t.hpCurrent).toBe(15)
		expect(t.sheet.attributes.cha).toBe(14)
		expect(t.sheet.path).toBe("Ace Trainer")
		expect(t.sheet.origin).toBe("kantoan")
		expect(t.inventory).toEqual(expect.arrayContaining([{ itemId: "poke-ball", quantity: 16 }, { itemId: "potion", quantity: 5 }, { itemId: "premier-ball", quantity: 1 }]))
	})

	test("Pokémon: species incl. regional forms, level, moves (no Struggle), ability, shiny, stats", () => {
		const sprig = andrew.pokemon.find((p) => p.speciesId === "sprigatito")!
		expect(sprig.level).toBe(3)
		expect(sprig.shiny).toBe(true)
		expect(sprig.abilityId).toBe("overgrow")
		expect(sprig.moves.map((m) => m.moveId).sort()).toEqual(["bite", "hone-claws", "leafage", "scratch"])
		expect(sprig.attributes).toEqual({ str: 13, dex: 15, con: 13, int: 6, wis: 10, cha: 11 })
		expect(sprig.hp.current).toBe(27)
		expect(sprig.nickname).toBeNull()
		const zig = andrew.pokemon.find((p) => p.speciesId === "galarian-zigzagoon")!
		expect(zig.abilityId).toBe("pickup")
		expect(zig.unmatched).toEqual([])
	})

	test("owner requests: trainer named after its token folder, PC-folder Pokémon go to the PC, nature Hardy", () => {
		expect(andrew.trainer?.name).toBe("Aegis")
		expect(andrew.pokemon.find((p) => p.speciesId === "galarian-zigzagoon")?.location).toBe("box")
		expect(andrew.pokemon.find((p) => p.speciesId === "sprigatito")?.location).toBe("party")
		expect(andrew.pokemon.every((p) => p.nature === "Hardy")).toBe(true)
	})

	test("name matching helpers", () => {
		expect(slug("Nidoran ♂")).toBe("nidoran-m")
		expect(matchSpecies({ name: "Nidoran ♂", items: [] }, data)).toBe("nidoran-m")
		expect(matchSpecies({ name: "Vulpix (Alola)", items: [] }, data)).toBe("alolan-vulpix")
		expect(matchSpecies({ name: "Totally Made Up", items: [] }, data)).toBeNull()
	})

	test("first six go to the party, the rest to the PC", () => {
		const many: FoundryExport = { ...fixture, actors: Array.from({ length: 8 }, (_v, i) => ({ ...fixture.actors.find((a) => a.name === "Sprigatito"), _id: `x${i}`, sort: i })) }
		const p = planImport(many, data).players[0].pokemon
		expect(p.filter((x) => x.location === "party")).toHaveLength(6)
		expect(p.filter((x) => x.location === "box")).toHaveLength(2)
	})
})
