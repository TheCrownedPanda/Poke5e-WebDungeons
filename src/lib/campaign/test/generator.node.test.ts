import { describe, expect, test } from "vitest"
import fs from "node:fs"
import path from "node:path"
import type { SpeciesData } from "../gameData"
import {
	encounterDifficulty, experienceAwarded, experienceBudget, filterPool, FAKEMON_IDS, generateEncounter, makeOneShiny,
	rollShinies, sortEncounter, srLabel, toEncounterSpecies, totalCount, totalExperience, totalShinies,
} from "../tools/generator"
import { buildEncounterPokemon, buildNpcTeam, rollPrizeMoney } from "../tools/encounterBuild"

const root = path.resolve(__dirname, "../../../..")
const species = (JSON.parse(fs.readFileSync(path.join(root, "static/data/pokemon.json"), "utf8")).items as SpeciesData[]).map(toEncounterSpecies)
const S = (id: string) => species.find((s) => s.id === id)!
const seeded = (seed = 1) => () => (seed = (seed * 16807) % 2147483647) / 2147483647

describe("XP (Poke5e 2024)", () => {
	test("awarded = 200 × level × SR", () => {
		expect(experienceAwarded(5, 2)).toBe(2000)
		expect(experienceAwarded(1, 0.125)).toBe(25)
	})
	test("budget = levels × 50 × (1 + 0.1 per extra Pokémon) × difficulty", () => {
		expect(experienceBudget([{ level: 1, numberOfPokemon: 1 }], "low")).toBe(50)
		expect(experienceBudget([{ level: 3, numberOfPokemon: 2 }, { level: 3, numberOfPokemon: 1 }], "moderate")).toBe(Math.round(6 * 50 * 1.1 * 1.5))
		expect(experienceBudget([{ level: 4, numberOfPokemon: 1 }], "high")).toBe(400)
	})
	test("difficulty labels", () => {
		expect(encounterDifficulty(40, 100, "low").label).toBe("Trivial")
		expect(encounterDifficulty(100, 100, "low").label).toBe("Low")
		expect(encounterDifficulty(100, 100, "moderate").label).toBe("Moderate")
		expect(encounterDifficulty(300, 100, "high").label).toBe("Deadly")
	})
	test("SR labels", () => {
		expect(srLabel(0.125)).toBe("⅛")
		expect(srLabel(3)).toBe("3")
	})
})

describe("pool filters", () => {
	test("biome, type, region native/found in, SR range", () => {
		filterPool(species, { biome: "cave", type: "rock", minSr: 1, maxSr: 5 }).forEach((s) => {
			if (!s.fk) expect(s.biomes).toContain("cave")
			expect(s.type).toContain("rock")
			expect(s.sr).toBeGreaterThanOrEqual(1)
			expect(s.sr).toBeLessThanOrEqual(5)
		})
		expect(filterPool(species, { regionType: "native", regionName: "Kanto" }).every((s) => s.fk || s.native === "Kanto")).toBe(true)
		expect(filterPool(species, { regionType: "found in", regionName: "Galar" }).map((s) => s.id)).toContain("bulbasaur")
	})
	test("Fakémon live anywhere and never shiny", () => {
		const rookite = S("rookite")
		expect(rookite.fk).toBe(true)
		expect(rookite.shiny).toBeNull()
		expect(filterPool([rookite], { biome: "ocean", regionName: "Kanto" })).toHaveLength(1)
		expect(FAKEMON_IDS).toHaveLength(12)
	})
})

describe("generateEncounter", () => {
	const pool = filterPool(species.filter((s) => !s.fk), { biome: "forest" })
	// Module/poke5e quirk kept on purpose: a species rolled twice at different levels merges into the first group
	// (keeping the first level), so the displayed total can drift a little above the budget the loop tracked.
	test("stays near the XP budget and within the level cap", () => {
		for (let seed = 1; seed < 30; seed++) {
			const enc = generateEncounter({ pool, targetExp: 600, maxLevel: 4, random: seeded(seed) })
			expect(totalExperience(enc)).toBeLessThanOrEqual(600 * 1.5)
			enc.forEach((g) => expect(g.level).toBeLessThanOrEqual(Math.max(4, g.species.minLevel)))
		}
	})
	test("respects the Pokémon limit", () => {
		for (let seed = 1; seed < 30; seed++) {
			expect(totalCount(generateEncounter({ pool, targetExp: 5000, pokemonLimit: 2, maxLevel: 5, random: seeded(seed) }))).toBeLessThanOrEqual(2)
		}
	})
	test("guaranteed Pokémon come first, use the budget, keep their shiny choice", () => {
		const enc = generateEncounter({ pool, targetExp: 400, maxLevel: 3, random: seeded(3), pinned: [{ species: S("pikachu"), level: 2, count: 2, shiny: true }] })
		expect(enc[0]).toMatchObject({ pinned: true, level: 2, count: 2, shiny: 2 })
		rollShinies(enc, 1_000_000, seeded(4))
		expect(enc[0].shiny).toBe(2)
		expect(totalExperience(enc)).toBeLessThanOrEqual(400 + 0) // pins can exceed alone, but here they fit
	})
	test("pinned level below the species minimum is raised to it", () => {
		const enc = generateEncounter({ pool: [], targetExp: 0, random: seeded(5), pinned: [{ species: S("charizard"), level: 1 }] })
		expect(enc[0].level).toBe(S("charizard").minLevel)
	})
	test("shinies: odds 1 makes everything shiny; make-one-shiny adds exactly one; sorted strongest first", () => {
		const enc = generateEncounter({ pool, targetExp: 2000, maxLevel: 5, random: seeded(9) })
		rollShinies(enc, 0, seeded(1))
		expect(totalShinies(enc)).toBe(0)
		expect(makeOneShiny(enc, seeded(2))).toBe(true)
		expect(totalShinies(enc)).toBe(1)
		rollShinies(enc, 1, seeded(1))
		expect(totalShinies(enc)).toBe(totalCount(enc))
		expect(makeOneShiny(enc)).toBe(false)
		const sorted = sortEncounter([...enc])
		for (let i = 1; i < sorted.length; i++) expect(sorted[i - 1].species.sr).toBeGreaterThanOrEqual(sorted[i].species.sr)
	})
})

const raw = JSON.parse(fs.readFileSync(path.join(root, "static/data/pokemon.json"), "utf8")).items as SpeciesData[]
const R = (id: string) => raw.find((s) => s.id === id)

describe("building encounters and NPC trainers", () => {
	test("one instance per Pokémon, exact shiny count, HP and moves scaled to level", () => {
		const groups = [{ species: S("pidgey"), level: 4, count: 3, exp: 0, shiny: 1 }]
		const mons = buildEncounterPokemon(groups, R, seeded(2))
		expect(mons).toHaveLength(3)
		expect(mons.filter((m) => m.shiny)).toHaveLength(1)
		mons.forEach((m) => {
			expect(m.level).toBe(4)
			expect(m.hp.current).toBe(m.hp.max)
			expect(m.moves.length).toBeGreaterThan(0)
			expect(m.moves.length).toBeLessThanOrEqual(4)
		})
	})
	test("NPC team: size, level range, specialty type, no Fakémon", () => {
		for (let seed = 1; seed < 20; seed++) {
			const team = buildNpcTeam(raw, { name: "Misty", specialty: "water", teamSize: 3, minLevel: 4, maxLevel: 6, biome: "", shinyOdds: 100 }, seeded(seed))
			expect(team.pokemon).toHaveLength(3)
			team.pokemon.forEach((p) => {
				expect(R(p.speciesId)!.type).toContain("water")
				expect(p.level).toBeLessThanOrEqual(Math.max(6, R(p.speciesId)!.minLevel))
				expect(p.level).toBeGreaterThanOrEqual(4)
			})
			expect(team.prizeDice).toBe(`${team.strongestLevel}d4 × 100`)
		}
	})
	test("prize money: the rules' example, strongest Lv 5 → 5d4 × 100 (500–2000)", () => {
		for (let seed = 1; seed < 50; seed++) {
			const m = rollPrizeMoney(5, seeded(seed))
			expect(m).toBeGreaterThanOrEqual(500)
			expect(m).toBeLessThanOrEqual(2000)
			expect(m % 100).toBe(0)
		}
	})
})

describe("trainer archetypes (owner request)", async () => {
	const { ARCHETYPES, archetypeSprites, GYM_LEADERS } = await import("../tools/trainerArchetypes")
	const catalog: string[] = JSON.parse(fs.readFileSync(path.join(root, "static/assets/trainers/index.json"), "utf8")).sprites
	test("every archetype (and every gym-leader type) has sprites in the local catalog", () => {
		for (const a of ARCHETYPES.filter((x) => x.id !== "gym-leader")) expect(archetypeSprites(a, catalog).length, a.id).toBeGreaterThan(0)
		const gym = ARCHETYPES.find((a) => a.id === "gym-leader")!
		for (const t of Object.keys(GYM_LEADERS)) expect(archetypeSprites(gym, catalog, t).length, t).toBeGreaterThan(0)
		expect(archetypeSprites(gym, catalog, "water")).toContain("misty")
	})
	test("Youngster teams stay humble; Rocket Grunts use their types", () => {
		const y = ARCHETYPES.find((a) => a.id === "youngster")!
		const r = ARCHETYPES.find((a) => a.id === "rocket-grunt")!
		for (let seed = 1; seed < 15; seed++) {
			buildNpcTeam(raw, { name: "", specialty: "", types: y.types, signature: y.signature, maxSr: y.maxSr, teamSize: 3, minLevel: 2, maxLevel: 4, biome: "", shinyOdds: 100 }, seeded(seed))
				.pokemon.forEach((p) => expect(R(p.speciesId)!.sr).toBeLessThanOrEqual(2))
			buildNpcTeam(raw, { name: "", specialty: "", types: r.types, signature: r.signature, teamSize: 3, minLevel: 3, maxLevel: 6, biome: "", shinyOdds: 100 }, seeded(seed))
				.pokemon.forEach((p) => expect(R(p.speciesId)!.type.some((t) => r.types.includes(t))).toBe(true))
		}
	})
})
