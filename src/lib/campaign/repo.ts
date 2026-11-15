// Server storage for trainers, Pokémon and inventory (Supabase tables from the phase 2/3 migrations).
// Row <-> game-type mapping is pure and tested; the rest are thin calls the store uses.
import type { RealtimeChannel } from "@supabase/supabase-js"
import { campaignDb as db } from "./supabase"
import type { SpeciesData } from "./gameData"
import type { Attributes, InventoryEntry, KnownMove, OwnedPokemon, StatusCondition, Trainer } from "./types"

export type TrainerRow = {
	id: string, campaign_id: string, owner_id: string | null, name: string, level: number, exp: number, money: number,
	sheet: Record<string, unknown>, pokedex: { seen: string[], caught: string[] }, hp_current: number | null,
	notes: string, box_names: string[], source_ref: string | null,
	/** DM override of the campaign party size for this trainer */
	party_size?: number | null,
}

export type PokemonRow = {
	id: string, campaign_id: string, trainer_id: string | null, species_id: string, level: number, exp: number,
	hp_max: number, hp_current: number, attributes: Attributes, nature: string, ability_id: string, shiny: boolean,
	nickname: string | null, moves: KnownMove[], held_item_id: string | null, status: string[],
	location: "party" | "box" | "none", box: number, slot: number, source_ref: string | null,
}

export type TrainerProgress = { method: "pokemon-levels" | "pokedex" | "milestone", level: number, current: number | null, target: number | null, ready: boolean, unlocked?: boolean }

export type InventoryRow = { trainer_id: string, item_id: string, quantity: number }

export function rowToPokemon(r: PokemonRow): OwnedPokemon {
	return {
		id: r.id, speciesId: r.species_id, nickname: r.nickname, level: r.level, exp: r.exp,
		hp: { current: r.hp_current, max: r.hp_max }, attributes: r.attributes, nature: r.nature, abilityId: r.ability_id,
		moves: r.moves ?? [], heldItemId: r.held_item_id, status: (r.status ?? []) as StatusCondition[], shiny: r.shiny,
		sourceRef: r.source_ref ?? undefined,
	}
}

export function pokemonToRow(p: OwnedPokemon, campaignId: string, trainerId: string | null): Omit<PokemonRow, "location" | "box" | "slot"> {
	return {
		id: p.id, campaign_id: campaignId, trainer_id: trainerId, species_id: p.speciesId, level: p.level, exp: p.exp,
		hp_max: p.hp.max, hp_current: p.hp.current, attributes: p.attributes, nature: p.nature, ability_id: p.abilityId,
		shiny: p.shiny, nickname: p.nickname, moves: p.moves, held_item_id: p.heldItemId, status: p.status,
		source_ref: p.sourceRef ?? null,
	}
}

/** Builds the game's Trainer from rows: party ordered by slot, boxes by box index then slot. */
export function rowsToTrainer(t: TrainerRow, pokemon: PokemonRow[], inventory: InventoryRow[]): Trainer {
	const bySlot = (a: PokemonRow, b: PokemonRow) => a.slot - b.slot || a.id.localeCompare(b.id)
	const party = pokemon.filter((p) => p.location === "party").sort(bySlot).map((p) => p.id)
	const boxCount = Math.max(t.box_names.length, ...pokemon.filter((p) => p.location !== "party").map((p) => p.box + 1), 1)
	const boxes = Array.from({ length: boxCount }, (_v, i) => ({
		name: t.box_names[i] ?? `Box ${i + 1}`,
		pokemon: pokemon.filter((p) => p.location !== "party" && p.box === i).sort(bySlot).map((p) => p.id),
	}))
	return {
		id: t.id, name: t.name, level: t.level, exp: t.exp, money: t.money,
		party, boxes,
		pokemon: Object.fromEntries(pokemon.map((p) => [p.id, rowToPokemon(p)])),
		inventory: inventory.map((i): InventoryEntry => ({ itemId: i.item_id, quantity: i.quantity })),
		pokedex: { seen: t.pokedex?.seen ?? [], caught: t.pokedex?.caught ?? [] },
	}
}

const must = <T>(res: { data: T | null, error: unknown }): T => {
	if (res.error) throw res.error
	return res.data as T
}

let channelSeq = 0

export const repo = {
	async trainers(campaignId: string): Promise<TrainerRow[]> {
		return must(await db.from("campaign_trainers").select("*").eq("campaign_id", campaignId).order("created_at"))
	},

	async load(trainerId: string): Promise<{ row: TrainerRow, trainer: Trainer }> {
		const [t, p, i] = await Promise.all([
			db.from("campaign_trainers").select("*").eq("id", trainerId).single(),
			db.from("campaign_pokemon").select("*").eq("trainer_id", trainerId),
			db.from("campaign_inventory").select("*").eq("trainer_id", trainerId),
		])
		const row = must<TrainerRow>(t)
		return { row, trainer: rowsToTrainer(row, must<PokemonRow[]>(p), must<InventoryRow[]>(i)) }
	},

	async createMyTrainer(campaignId: string, name: string): Promise<string> {
		return must(await db.rpc("create_my_trainer", { _campaign: campaignId, _name: name }))
	},

	/** DM: create a trainer for a player (or an NPC when ownerId is null). */
	async createTrainer(campaignId: string, ownerId: string | null, name: string, sheet?: Record<string, unknown>): Promise<string> {
		return must<{ id: string }>(await db.from("campaign_trainers").insert({ campaign_id: campaignId, owner_id: ownerId, name, ...(sheet ? { sheet } : {}) }).select("id").single()).id
	},

	async arrange(trainer: Trainer): Promise<void> {
		must(await db.rpc("arrange_pokemon", { _trainer: trainer.id, _party: trainer.party, _boxes: trainer.boxes.map((b) => b.pokemon) }))
	},

	async setBoxNames(trainerId: string, names: string[]): Promise<void> {
		must(await db.from("campaign_trainers").update({ box_names: names }).eq("id", trainerId))
	},

	async rename(trainerId: string, name: string): Promise<void> {
		must(await db.from("campaign_trainers").update({ name }).eq("id", trainerId))
	},

	/** Player-safe fields only; DM-only changes go through dmUpdatePokemon. */
	async updatePokemon(p: OwnedPokemon): Promise<void> {
		must(await db.from("campaign_pokemon").update({
			nickname: p.nickname, hp_current: p.hp.current, moves: p.moves, held_item_id: p.heldItemId, status: p.status,
		}).eq("id", p.id))
	},

	async dmUpdatePokemon(p: OwnedPokemon, campaignId: string, trainerId: string | null): Promise<void> {
		const row: Partial<PokemonRow> = pokemonToRow(p, campaignId, trainerId)
		delete row.id
		must(await db.from("campaign_pokemon").update(row).eq("id", p.id))
	},

	/** DM: add a Pokémon to a trainer at a location. */
	async addPokemon(p: OwnedPokemon, campaignId: string, trainerId: string, at: { location: "party" | "box", box: number, slot: number }): Promise<void> {
		must(await db.from("campaign_pokemon").insert({ ...pokemonToRow(p, campaignId, trainerId), ...at }))
	},

	async levelUpPokemon(id: string, c: { speciesId: string, hpGain: number, attributes: Attributes, moves: KnownMove[], abilityId: string }): Promise<void> {
		must(await db.rpc("level_up_pokemon", { _pokemon: id, _species: c.speciesId, _hp_gain: c.hpGain, _attributes: c.attributes, _moves: c.moves, _ability: c.abilityId }))
	},

	async trainerProgress(trainerId: string): Promise<TrainerProgress> {
		return must(await db.rpc("trainer_level_progress", { _trainer: trainerId }))
	},

	async levelUpTrainer(trainerId: string): Promise<number> {
		return must(await db.rpc("level_up_trainer", { _trainer: trainerId }))
	},

	async useItem(trainerId: string, itemId: string, target: string | null, heal: number, cures: string[], revive: boolean): Promise<number> {
		return must(await db.rpc("use_item", { _trainer: trainerId, _item: itemId, _target: target, _heal: heal, _cure: cures, _revive: revive }))
	},

	async setMoves(pokemonId: string, moveIds: string[]): Promise<void> {
		must(await db.rpc("set_moves", { _pokemon: pokemonId, _moves: moveIds }))
	},

	async updateTrainerSheet(trainerId: string, sheet: Record<string, unknown>, hpCurrent: number | null): Promise<void> {
		must(await db.from("campaign_trainers").update({ sheet, hp_current: hpCurrent }).eq("id", trainerId))
	},

	async setPokedex(trainerId: string, pokedex: Trainer["pokedex"]): Promise<void> {
		must(await db.from("campaign_trainers").update({ pokedex }).eq("id", trainerId))
	},

	async setInventory(trainerId: string, itemId: string, quantity: number): Promise<void> {
		if (quantity <= 0) must(await db.from("campaign_inventory").delete().eq("trainer_id", trainerId).eq("item_id", itemId))
		else must(await db.from("campaign_inventory").upsert({ trainer_id: trainerId, item_id: itemId, quantity }))
	},

	/**
	 * Calls onChange whenever this trainer, its Pokémon or its inventory change on the server (any device).
	 * Also fires once the subscription is live (catching anything that changed while it connected), and when a
	 * sleeping phone or background tab comes back, since sockets can drop events while suspended.
	 */
	/** This campaign's DM-made custom species (full species entries). */
	async customSpecies(campaignId: string): Promise<SpeciesData[]> {
		const { data, error } = await db.from("campaign_species").select("id, data").eq("campaign_id", campaignId)
		if (error) throw error
		return (data ?? []).map((r) => ({ ...(r.data as SpeciesData), id: r.id, custom: true }))
	},

	async saveCustomSpecies(campaignId: string, species: SpeciesData): Promise<void> {
		const { error } = await db.from("campaign_species").upsert({ campaign_id: campaignId, id: species.id, data: species })
		if (error) throw error
	},

	async deleteCustomSpecies(campaignId: string, id: string): Promise<void> {
		const { error } = await db.from("campaign_species").delete().eq("campaign_id", campaignId).eq("id", id)
		if (error) throw error
	},

	subscribeCustomSpecies(campaignId: string, onChange: () => void): () => void {
		const channel: RealtimeChannel = db.channel(`species:${campaignId}:${++channelSeq}`)
			.on("postgres_changes", { event: "*", schema: "public", table: "campaign_species", filter: `campaign_id=eq.${campaignId}` }, onChange)
			.subscribe()
		return () => { void db.removeChannel(channel) }
	},

	subscribe(trainerId: string, onChange: () => void): () => void {
		const channel: RealtimeChannel = db.channel(`trainer:${trainerId}:${++channelSeq}`)
			.on("postgres_changes", { event: "*", schema: "public", table: "campaign_trainers", filter: `id=eq.${trainerId}` }, onChange)
			.on("postgres_changes", { event: "*", schema: "public", table: "campaign_pokemon", filter: `trainer_id=eq.${trainerId}` }, onChange)
			.on("postgres_changes", { event: "*", schema: "public", table: "campaign_inventory", filter: `trainer_id=eq.${trainerId}` }, onChange)
			.subscribe((status) => { if (status === "SUBSCRIBED") onChange() })
		const wake = () => { if (document.visibilityState === "visible") onChange() }
		document.addEventListener("visibilitychange", wake)
		window.addEventListener("focus", wake)
		return () => {
			document.removeEventListener("visibilitychange", wake)
			window.removeEventListener("focus", wake)
			void db.removeChannel(channel)
		}
	},
}
