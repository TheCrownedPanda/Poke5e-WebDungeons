import { describe, expect, it } from "vitest"
import { addTown, fill, generateRegion, moveTown, paint, reachable, REGION_SIZES, removeTown, setTownGym, tileAt, zoneAt } from "../region/region"
import biomes from "../../../../static/data/biomes.json"

const biomeIds = new Set((biomes as { items: { id: string }[] }).items.map((b) => b.id))

describe("region generator", () => {
	it("is deterministic for a seed and different for another", () => {
		const a = generateRegion({ seed: "alpha" }), b = generateRegion({ seed: "alpha" }), c = generateRegion({ seed: "beta" })
		expect(a.tiles).toBe(b.tiles)
		expect(a.towns.map((t) => t.name)).toEqual(b.towns.map((t) => t.name))
		expect(c.tiles).not.toBe(a.tiles)
	})

	for (const size of ["compact", "full", "grand"] as const) {
		it(`${size}: every town is reachable on foot from the home town, with the right buildings`, () => {
			for (const seed of (size === "grand" ? ["one", "two", "three"] : ["one", "two", "three", "four", "five", "six"])) {
				const r = generateRegion({ seed, size })
				const spec = REGION_SIZES[size]
				expect(r.tiles).toHaveLength(spec.width * spec.height)
				expect(r.towns).toHaveLength(spec.towns)
				// the main road plus side routes that make loops
				expect(r.routes.filter((x) => !x.side)).toHaveLength(spec.towns - 1)
				expect(r.routes.filter((x) => x.side).length).toBeGreaterThan(0)
				expect(r.towns.filter((t) => t.gym)).toHaveLength(spec.gyms)
				expect(r.towns.some((t) => t.kind === "city") && r.towns.some((t) => t.kind === "village")).toBe(true)
				expect(r.towns.filter((t) => t.kind === "village" && t.gym)).toHaveLength(0)
				const home = r.towns[0]
				const seen = reachable(r, home.x, home.y + home.h - 1)
				for (const t of r.towns) {
					// some paved tile of each town is reachable
					let ok = false
					for (let y = t.y; y < t.y + t.h && !ok; y++) for (let x = t.x; x < t.x + t.w && !ok; x++) ok = tileAt(r, x, y) === "R" && !!seen[y * r.width + x]
					expect(ok, `${seed}: ${t.name} reachable`).toBe(true)
					const tiles = r.tiles.slice(0) // buildings inside the town rectangle
					const inTown = (code: string) => { for (let y = t.y; y < t.y + t.h; y++) for (let x = t.x; x < t.x + t.w; x++) if (tiles[y * r.width + x] === code) return true; return false }
					expect(inTown("N"), `${t.name} has a Pokémon Center`).toBe(true)
					expect(inTown("Y")).toBe(t.gym)
					expect(inTown("L")).toBe(t.league)
				}
				expect(r.towns[0].gym).toBe(false)
				expect(r.towns.filter((t) => t.league)).toHaveLength(spec.league ? 1 : 0)
				// a busy map: several kinds of terrain
				const kinds = new Set(r.tiles)
				for (const code of ["W", "T", "F", "M", "P", "O"]) expect(kinds.has(code), `${seed}: has ${code}`).toBe(true)
				expect(["I", "D", "Q", "V"].filter((c) => kinds.has(c)).length, `${seed}: climate biomes`).toBeGreaterThanOrEqual(2)
				// encounter zones: known biomes, levels rising along the way
				for (const route of r.routes) expect(biomeIds.has(route.biome), route.biome).toBe(true)
				const mins = r.routes.filter((x) => !x.side).map((x) => x.minLevel)
				expect([...mins].sort((p, q) => p - q)).toEqual(mins)
				expect(new Set(r.towns.map((t) => t.name)).size).toBe(r.towns.length)
			}
		})
	}

	it("never names a place after one from the official games", () => {
		const banned = ["dewford", "slateport", "saffron"]
		for (let i = 0; i < 60; i++) for (const t of generateRegion({ seed: `names-${i}`, size: "grand" }).towns) {
			expect(banned.some((b) => t.name.toLowerCase().startsWith(b)), t.name).toBe(false)
		}
	})

	it("finds the zone (town or route) for a tile", () => {
		const r = generateRegion({ seed: "zones" })
		const t = r.towns[2]
		expect(zoneAt(r, t.x + 1, t.y + 1)).toMatchObject({ kind: "town", town: { id: t.id } })
		const [x, y] = r.routes[1].path[Math.floor(r.routes[1].path.length / 2)]
		const z = zoneAt(r, x, y)
		expect(z?.kind).toBe("route")
	})
})

describe("region editing", () => {
	const base = generateRegion({ seed: "edit" })
	const count = (tiles: string, code: string, r = base, rect?: { x: number, y: number, w: number, h: number }) => {
		let n = 0
		for (let y = 0; y < r.height; y++) for (let x = 0; x < r.width; x++) {
			if (rect && (x < rect.x || y < rect.y || x >= rect.x + rect.w || y >= rect.y + rect.h)) continue
			if (tiles[y * r.width + x] === code) n++
		}
		return n
	}
	it("paints with a brush and leaves the original untouched", () => {
		const r1 = paint(base, 20, 20, "W", 3)
		for (let y = 19; y <= 21; y++) for (let x = 19; x <= 21; x++) expect(tileAt(r1, x, y)).toBe("W")
		expect(base.tiles).not.toBe(r1.tiles)
		expect(r1.tiles).toHaveLength(base.tiles.length)
		expect(tileAt(paint(base, 20, 20, "S", 1), 21, 20)).toBe(tileAt(base, 21, 20))
	})
	it("flood-fills one connected area only", () => {
		const t = base.towns[0]
		const filled = fill(base, t.x + 5, t.y + 4, "S") // the paved square
		expect(count(filled.tiles, "R", filled, t)).toBe(0)
		expect(count(filled.tiles, "R")).toBeGreaterThan(0) // other towns keep their paving
	})
	it("moves a town with its buildings; the old spot becomes grass", () => {
		const t = base.towns.find((x) => x.gym)!
		const gymTiles = count(base.tiles, "Y", base, t)
		const moved = moveTown(base, t.id, 30, 30)
		const nt = moved.towns.find((x) => x.id === t.id)!
		expect(count(moved.tiles, "N", moved, nt)).toBe(4)
		expect(gymTiles).toBeGreaterThanOrEqual(9)
		expect(count(moved.tiles, "Y", moved, nt)).toBe(gymTiles)
		expect(Math.abs(nt.x + Math.floor(nt.w / 2) - 30) + Math.abs(nt.y + Math.floor(nt.h / 2) - 30)).toBeLessThanOrEqual(1)
	})
	it("adds, removes and re-lays towns", () => {
		const added = addTown(base, 40, 40, "Newtown")
		const nt = added.towns.at(-1)!
		expect(nt).toMatchObject({ name: "Newtown", gym: true, order: base.towns.length })
		expect(count(added.tiles, "N", added, nt)).toBe(4)
		const noGym = setTownGym(added, nt.id, false)
		expect(count(noGym.tiles, "Y", noGym, nt)).toBe(0)
		const removed = removeTown(noGym, nt.id)
		expect(removed.towns.map((t) => t.order)).toEqual(base.towns.map((_, i) => i))
		expect(count(removed.tiles, "N", removed, nt)).toBe(0)
	})
})
