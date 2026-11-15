// DM encounter data: saved encounters (draft/active/ended), encounter tables (saved generator setups), clean-up.
import { campaignDb as db, friendlyError } from "./supabase"
import { pokemonToRow, rowToPokemon, type PokemonRow } from "./repo"
import type { OwnedPokemon } from "./types"

export type EncounterRow = {
	id: string, campaign_id: string, kind: "wild" | "trainer", title: string, status: "draft" | "active" | "ended",
	biome: string | null, npc_trainer_id: string | null, participants: string[],
	reveal: { hp: boolean, level: boolean, moves: boolean }, prize_money: number,
	config: Record<string, unknown>, log: string[], created_at: string,
}
export type EncounterTableRow = { id: string, campaign_id: string, name: string, config: GeneratorConfig, created_at: string }

/** Everything on the generator form (the module's encounter window), saved with encounters and in encounter tables. */
export type GeneratorConfig = {
	players: { level: number, numberOfPokemon: number }[],
	biome: string, type: string, regionType: "native" | "found in", regionName: string,
	difficulty: "low" | "moderate" | "high", limited: "no" | "yes", limit: number,
	minSr: string, maxSr: string, forceShiny: boolean,
	pins: { speciesId: string, level: string, count: number, shiny: boolean }[],
}

export const DEFAULT_GENERATOR: GeneratorConfig = {
	players: [{ level: 1, numberOfPokemon: 1 }],
	biome: "", type: "", regionType: "native", regionName: "",
	difficulty: "low", limited: "no", limit: 1, minSr: "", maxSr: "", forceShiny: false, pins: [],
}

let seq = 0

class EncounterState {
	campaignId = $state<string | null>(null)
	encounters = $state<EncounterRow[]>([])
	tables = $state<EncounterTableRow[]>([])
	error = $state<string | null>(null)
	private channel: ReturnType<typeof db.channel> | null = null

	async open(campaignId: string) {
		if (this.campaignId === campaignId && this.channel) return
		this.close()
		this.campaignId = campaignId
		await this.reload()
		this.channel = db.channel(`encounters:${campaignId}:${++seq}`)
			.on("postgres_changes", { event: "*", schema: "public", table: "campaign_encounters", filter: `campaign_id=eq.${campaignId}` }, () => void this.reload())
			.subscribe()
	}

	close() {
		if (this.channel) void db.removeChannel(this.channel)
		this.channel = null
	}

	async reload() {
		if (!this.campaignId) return
		const [e, t] = await Promise.all([
			db.from("campaign_encounters").select("*").eq("campaign_id", this.campaignId).order("created_at", { ascending: false }),
			db.from("campaign_encounter_tables").select("*").eq("campaign_id", this.campaignId).order("name"),
		])
		this.error = e.error ? friendlyError(e.error) : t.error ? friendlyError(t.error) : null
		this.encounters = (e.data ?? []) as EncounterRow[]
		this.tables = (t.data ?? []) as EncounterTableRow[]
	}

	/** Saves an encounter with its Pokémon (wild ones unowned; an NPC trainer's on that trainer). */
	async create(encounter: Partial<EncounterRow>, pokemon: OwnedPokemon[], trainerId: string | null = null): Promise<{ id?: string, error?: string }> {
		if (!this.campaignId) return { error: "No campaign." }
		const rows = pokemon.map((p) => pokemonToRow(p, this.campaignId!, trainerId))
		const { data, error } = await db.rpc("create_encounter", { _campaign: this.campaignId, _encounter: encounter, _pokemon: rows })
		if (error) return { error: friendlyError(error) }
		await this.reload()
		return { id: data as string }
	}

	async update(id: string, patch: Partial<EncounterRow>): Promise<string | null> {
		const { error } = await db.from("campaign_encounters").update({ ...patch, updated_at: new Date().toISOString() }).eq("id", id)
		await this.reload()
		return error ? friendlyError(error) : null
	}

	async remove(id: string): Promise<string | null> {
		const { error } = await db.from("campaign_encounters").delete().eq("id", id)
		await this.reload()
		return error ? friendlyError(error) : null
	}

	async pokemonOf(encounterId: string): Promise<OwnedPokemon[]> {
		const { data } = await db.from("campaign_pokemon").select("*").eq("encounter_id", encounterId).order("slot")
		return ((data ?? []) as PokemonRow[]).map(rowToPokemon)
	}

	async saveTable(name: string, config: GeneratorConfig): Promise<string | null> {
		const existing = this.tables.find((t) => t.name.toLowerCase() === name.trim().toLowerCase())
		const { error } = existing
			? await db.from("campaign_encounter_tables").update({ config }).eq("id", existing.id)
			: await db.from("campaign_encounter_tables").insert({ campaign_id: this.campaignId, name: name.trim(), config })
		await this.reload()
		return error ? friendlyError(error) : null
	}

	async deleteTable(id: string) {
		await db.from("campaign_encounter_tables").delete().eq("id", id)
		await this.reload()
	}

	async cleanup(): Promise<{ count?: number, error?: string }> {
		const { data, error } = await db.rpc("cleanup_generated_pokemon", { _campaign: this.campaignId })
		return error ? { error: friendlyError(error) } : { count: data as number }
	}
}

export const encounterState = new EncounterState()
