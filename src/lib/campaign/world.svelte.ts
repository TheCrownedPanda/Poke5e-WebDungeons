// Overworld (stage 3): the DM's active region, everyone's position on it (live), walking, and wild Pokémon in tall
// grass / caves / swamp. Steps are checked by the server (world_move); the screen moves first so walking feels instant.
import { campaignDb as db, friendlyError } from "./supabase"
import { game } from "./store.svelte"
import { pokemonToRow } from "./repo"
import { rollPokemon } from "./rules"
import { filterPool, toEncounterSpecies } from "./tools/generator"
import { ENCOUNTER_TILES, tileAt, WALKABLE, zoneAt, type Region, type RegionSize, type Tile } from "./region/region"

export type Facing = "up" | "down" | "left" | "right"
export type WorldPosition = { trainer_id: string, campaign_id: string, region_id: string, x: number, y: number, facing: Facing, updated_at: string, name?: string, avatar?: string | null }
export type RegionRow = { id: string, name: string, seed: string, size: string, width: number, height: number, tiles: string, meta: Pick<Region, "towns" | "routes"> }

let seq = 0
/** steps of grace after a wild encounter before the next can happen */
const GRACE_STEPS = 6

export const regionFromRow = (r: RegionRow): Region => ({
	name: r.name, seed: r.seed, size: r.size as RegionSize, width: r.width, height: r.height, tiles: r.tiles,
	towns: r.meta?.towns ?? [], routes: r.meta?.routes ?? [],
})

/** Picks a wild Pokémon for a route zone: a species from the zone's biome that can appear at those levels. */
export function rollWild(zone: { biome: string, minLevel: number, maxLevel: number }, rand: () => number = Math.random) {
	const data = game.data
	if (!data) return null
	const all = [...data.species.values()].filter((s) => !s.id.includes("-mega") && !s.id.includes("-gmax"))
	const fits = (biome: string) => filterPool(all.map(toEncounterSpecies), { biome }).filter((s) => s.minLevel <= zone.maxLevel && !s.fk && !s.custom)
	let pool = fits(zone.biome)
	if (!pool.length) pool = fits("")
	if (!pool.length) return null
	// weaker species turn up more often (weight by 1 / (1 + SR))
	const weights = pool.map((s) => 1 / (1 + s.sr))
	let roll = rand() * weights.reduce((a, b) => a + b, 0), pickIdx = 0
	while (pickIdx < pool.length - 1 && (roll -= weights[pickIdx]) > 0) pickIdx++
	const species = data.species.get(pool[pickIdx].id)!
	const lo = Math.max(zone.minLevel, species.minLevel), hi = Math.max(lo, zone.maxLevel)
	const level = lo + Math.floor(rand() * (hi - lo + 1))
	return rollPokemon(species, level, { rng: rand })
}

class WorldState {
	campaignId = $state<string | null>(null)
	regionId = $state<string | null>(null)
	encounterRate = $state(10)
	region = $state<Region | null>(null)
	positions = $state<WorldPosition[]>([])
	error = $state<string | null>(null)
	/** last thing that happened (for the screen's message line) */
	note = $state<string | null>(null)
	private channel: ReturnType<typeof db.channel> | null = null
	private loadedRegion: string | null = null
	private sending = false
	/** single steps waiting to be sent, in order */
	private steps: { x: number, y: number, facing: Facing }[] = []
	private grace = 0

	async watch(campaignId: string) {
		if (this.campaignId === campaignId && this.channel) return
		this.stop()
		this.campaignId = campaignId
		await this.reload()
		this.channel = db.channel(`world:${campaignId}:${++seq}`)
			.on("postgres_changes", { event: "*", schema: "public", table: "campaign_world_state", filter: `campaign_id=eq.${campaignId}` }, () => void this.reload())
			.on("postgres_changes", { event: "*", schema: "public", table: "campaign_world_positions", filter: `campaign_id=eq.${campaignId}` }, (p) => this.applyPosition(p))
			.on("postgres_changes", { event: "UPDATE", schema: "public", table: "campaign_regions", filter: `campaign_id=eq.${campaignId}` }, (p) => {
				if ((p.new as { id?: string }).id === this.regionId) { this.loadedRegion = null; void this.reload() }
			})
			.subscribe((status) => { if (status === "SUBSCRIBED") void this.reload() })
	}

	stop() {
		if (this.channel) void db.removeChannel(this.channel)
		this.channel = null
	}

	private applyPosition(p: { eventType: string, new: unknown, old: unknown }) {
		const row = (p.eventType === "DELETE" ? p.old : p.new) as WorldPosition
		if (!row?.trainer_id) return
		if (p.eventType === "DELETE") { this.positions = this.positions.filter((x) => x.trainer_id !== row.trainer_id); return }
		// my own walking is drawn locally; ignore echoes while steps are still being sent
		if (row.trainer_id === game.trainer?.id && (this.sending || this.steps.length)) return
		const i = this.positions.findIndex((x) => x.trainer_id === row.trainer_id)
		this.positions = i < 0 ? [...this.positions, row] : this.positions.map((x) => x.trainer_id === row.trainer_id ? row : x)
	}

	async reload() {
		const id = this.campaignId
		if (!id) return
		const { data: st } = await db.from("campaign_world_state").select("region_id, encounter_rate").eq("campaign_id", id).maybeSingle()
		if (this.campaignId !== id) return
		this.regionId = (st?.region_id as string | null) ?? null
		this.encounterRate = (st?.encounter_rate as number | undefined) ?? 10
		if (!this.regionId) { this.region = null; this.positions = []; this.loadedRegion = null; return }
		if (this.loadedRegion !== this.regionId) {
			const { data, error } = await db.from("campaign_regions").select("*").eq("id", this.regionId).maybeSingle()
			if (error) { this.error = friendlyError(error); return }
			this.region = data ? regionFromRow(data as RegionRow) : null
			this.loadedRegion = this.regionId
		}
		const { data: pos } = await db.from("campaign_world_positions").select("*").eq("campaign_id", id).eq("region_id", this.regionId)
		this.positions = (pos ?? []) as WorldPosition[]
	}

	get me(): WorldPosition | null { return this.positions.find((p) => p.trainer_id === game.trainer?.id) ?? null }

	/** Puts my trainer on the map (home town the first time). */
	async enter() {
		const t = game.trainer
		if (!t || !this.regionId) return
		const { data, error } = await db.rpc("world_enter", { _trainer: t.id })
		if (error) { this.error = friendlyError(error); return }
		const row = data as WorldPosition
		this.positions = [...this.positions.filter((x) => x.trainer_id !== row.trainer_id), row]
	}

	/** One step. Returns false if blocked. */
	step(dx: number, dy: number): boolean {
		const me = this.me, r = this.region
		if (!me || !r) return false
		const facing: Facing = dx > 0 ? "right" : dx < 0 ? "left" : dy > 0 ? "down" : "up"
		const x = me.x + dx, y = me.y + dy
		const tile = tileAt(r, x, y)
		if (!tile || !WALKABLE.has(tile)) {
			this.positions = this.positions.map((p) => p.trainer_id === me.trainer_id ? { ...p, facing } : p)
			return false
		}
		this.positions = this.positions.map((p) => p.trainer_id === me.trainer_id ? { ...p, x, y, facing } : p)
		this.steps.push({ x, y, facing })
		void this.flush()
		this.afterStep(tile, x, y)
		return true
	}

	/** Sends queued steps to the server one at a time, in order (it only accepts single steps). */
	private async flush() {
		const t = game.trainer
		if (this.sending || !t) return
		this.sending = true
		try {
			while (this.steps.length) {
				const st = this.steps.shift()!
				const { error } = await db.rpc("world_move", { _trainer: t.id, _x: st.x, _y: st.y, _facing: st.facing })
				if (error) { this.steps = []; this.error = friendlyError(error); await this.reload(); return }
			}
		} finally {
			this.sending = false
		}
	}

	private afterStep(tile: Tile, x: number, y: number) {
		const r = this.region!
		const z = zoneAt(r, x, y)
		if (z?.kind === "town" && tile === "R") this.note = z.town.name
		if (this.grace > 0) { this.grace--; return }
		if (!ENCOUNTER_TILES.has(tile) || z?.kind !== "route") return
		if (Math.random() * 100 >= this.encounterRate) return
		this.grace = GRACE_STEPS
		void this.wild(z.route, tile)
	}

	private async wild(route: { name: string, biome: string, minLevel: number, maxLevel: number }, tile: Tile) {
		const t = game.trainer
		// caves have cave Pokémon whatever the route around them is
		const p = rollWild({ biome: tile === "K" ? "cave" : route.biome, minLevel: route.minLevel, maxLevel: route.maxLevel })
		if (!t || !p || !this.campaignId) return
		// let the step reach the server first (the encounter checks where the trainer stands)
		while (this.sending || this.steps.length) await new Promise((res) => setTimeout(res, 40))
		const name = game.species(p.speciesId)?.name ?? p.speciesId
		const { error } = await db.rpc("world_wild_encounter", {
			_trainer: t.id, _pokemon: pokemonToRow(p, this.campaignId, null), _title: `Wild ${name} · ${route.name}`, _biome: route.biome,
		})
		if (error) { this.error = friendlyError(error); return }
		this.note = `A wild ${name} appeared!`
	}

	// ---- DM
	async setActive(regionId: string | null) {
		if (!this.campaignId) return "No campaign."
		const { error } = await db.from("campaign_world_state").upsert({ campaign_id: this.campaignId, region_id: regionId, encounter_rate: this.encounterRate, updated_at: new Date().toISOString() })
		await this.reload()
		return error ? friendlyError(error) : null
	}
	async setRate(rate: number) {
		if (!this.campaignId) return "No campaign."
		this.encounterRate = Math.max(0, Math.min(100, Math.round(rate)))
		const { error } = await db.from("campaign_world_state").upsert({ campaign_id: this.campaignId, region_id: this.regionId, encounter_rate: this.encounterRate, updated_at: new Date().toISOString() })
		return error ? friendlyError(error) : null
	}
}

export const world = new WorldState()
