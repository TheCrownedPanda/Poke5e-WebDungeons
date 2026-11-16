import { describe, expect, it } from "vitest"
import { generateRegion, WALKABLE, type Tile } from "../region/region"
import { areaReachable, generateAreas } from "../region/area"

describe("area maps", () => {
	for (const [size, seeds] of [["compact", ["a", "b", "c", "d"]], ["full", ["e", "f"]], ["grand", ["g"]]] as const) {
		it(`${size}: every town and route has a walkable map whose exits all connect`, () => {
			for (const seed of seeds) {
				const r = generateRegion({ seed, size })
				const areas = generateAreas(r)
				expect(areas).toHaveLength(r.towns.length + r.routes.length)
				for (const a of areas) {
					expect(a.tiles).toHaveLength(a.width * a.height)
					const at = (x: number, y: number) => a.tiles[y * a.width + x] as Tile
					expect(WALKABLE.has(at(a.spawn.x, a.spawn.y)), `${seed} ${a.name} spawn`).toBe(true)
					const seen = areaReachable(a, a.spawn.x, a.spawn.y)
					for (const e of a.exits) {
						expect(WALKABLE.has(at(e.x, e.y)), `${seed} ${a.name} exit tile`).toBe(true)
						expect(!!seen[e.y * a.width + e.x], `${seed} ${a.name} exit to ${e.to} reachable`).toBe(true)
						expect(!!seen[e.arrive.y * a.width + e.arrive.x], `${seed} ${a.name} arrival reachable`).toBe(true)
						expect(e.x === 0 || e.y === 0 || e.x === a.width - 1 || e.y === a.height - 1, "exit on the edge").toBe(true)
					}
					// each exit leads somewhere that has a way back
					for (const e of a.exits) {
						const there = areas.find((b) => b.zoneId === e.to)
						expect(there?.exits.some((b) => b.to === a.zoneId), `${a.name} ↔ ${e.to}`).toBe(true)
					}
					if (a.kind === "town") {
						const town = r.towns.find((t) => t.id === a.zoneId)!
						expect(a.tiles.includes("N"), `${a.name} has a Pokémon Center`).toBe(true)
						expect(a.tiles.includes("Y")).toBe(town.gym)
						// the Center's door (below its bottom edge) opens onto somewhere reachable
						const i = a.tiles.indexOf("N"), nx = i % a.width
						let ny = Math.floor(i / a.width)
						while (at(nx, ny + 1) === "N") ny++
						let ok = false
						for (let x = nx; at(x, ny) === "N"; x++) if (seen[(ny + 1) * a.width + x]) ok = true
						expect(ok, `${a.name} Center door`).toBe(true)
					} else {
						expect([..."TKQ"].some((c) => a.tiles.includes(c)), `${a.name} has somewhere wild Pokémon live`).toBe(true)
						expect(a.wild).toBe(true)
						expect(a.exits).toHaveLength(2)
					}
				}
			}
		})
	}

	it("is the same every time for a region", () => {
		const r = generateRegion({ seed: "same" })
		expect(generateAreas(r).map((a) => a.tiles)).toEqual(generateAreas(r).map((a) => a.tiles))
	})
})
