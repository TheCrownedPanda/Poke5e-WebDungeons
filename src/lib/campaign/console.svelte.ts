// DM console data: every trainer, Pokémon, inventory and the audit log of one campaign, kept live with Realtime.
import { campaignDb as db, friendlyError } from "./supabase"
import type { InventoryRow, PokemonRow, TrainerRow } from "./repo"
import { sessionState } from "./session.svelte"

export type AuditRow = {
	id: number, campaign_id: string, actor: string | null, table_name: string, action: "INSERT" | "UPDATE" | "DELETE",
	row_key: Record<string, string>, old_row: Record<string, unknown> | null, new_row: Record<string, unknown> | null,
	summary: string, at: string, undone_at: string | null,
}

export type CampaignSettingsRow = {
	partySize: number, boxSize: number, shinyOdds: number, edition: "2018" | "2024", startingMoney: number,
	playerVisibility: "full" | "summary" | "none",
	trainerLeveling: "pokemon-levels" | "pokedex" | "milestone",
	includeFakemon: boolean,
	/** milestone leveling: players may level their own trainer up to milestoneLevel while this is on */
	milestoneUnlocked?: boolean,
	milestoneLevel?: number | null,
	/** …and their Pokémon up to this level without needing the EXP (null = Pokémon level by EXP only) */
	pokemonMilestoneLevel?: number | null,
	explore?: boolean,
	exploreBiomes?: string[],
	exploreSteps?: number | null,
	/** trades between players wait for the DM's approval */
	tradeApproval?: boolean,
}

let channelSeq = 0

class ConsoleState {
	campaignId = $state<string | null>(null)
	trainers = $state<TrainerRow[]>([])
	pokemon = $state<PokemonRow[]>([])
	inventory = $state<InventoryRow[]>([])
	audit = $state<AuditRow[]>([])
	names = $state<Record<string, string>>({})
	loading = $state(false)
	error = $state<string | null>(null)
	private channel: ReturnType<typeof db.channel> | null = null
	private timer: ReturnType<typeof setTimeout> | undefined

	async open(campaignId: string) {
		if (this.campaignId === campaignId && this.channel) return
		this.close()
		this.campaignId = campaignId
		this.loading = true
		await this.reload()
		this.loading = false
		this.channel = db.channel(`console:${campaignId}:${++channelSeq}`)
			.on("postgres_changes", { event: "*", schema: "public", table: "campaign_trainers", filter: `campaign_id=eq.${campaignId}` }, () => this.soon())
			.on("postgres_changes", { event: "*", schema: "public", table: "campaign_pokemon", filter: `campaign_id=eq.${campaignId}` }, () => this.soon())
			.on("postgres_changes", { event: "*", schema: "public", table: "campaign_inventory" }, () => this.soon())
			.on("postgres_changes", { event: "INSERT", schema: "public", table: "campaign_audit", filter: `campaign_id=eq.${campaignId}` }, () => this.soon())
			.subscribe((status) => { if (status === "SUBSCRIBED") this.soon() })
	}

	close() {
		if (this.channel) void db.removeChannel(this.channel)
		this.channel = null
	}

	private soon() {
		clearTimeout(this.timer)
		this.timer = setTimeout(() => void this.reload(), 150)
	}

	async reload() {
		const id = this.campaignId
		if (!id) return
		try {
			const [t, p, a, m] = await Promise.all([
				db.from("campaign_trainers").select("*").eq("campaign_id", id).order("created_at"),
				db.from("campaign_pokemon").select("*").eq("campaign_id", id),
				db.from("campaign_audit").select("*").eq("campaign_id", id).order("id", { ascending: false }).limit(60),
				sessionState.members(),
			])
			if (t.error) throw t.error
			if (p.error) throw p.error
			if (a.error) throw a.error
			const ids = (t.data ?? []).map((x) => x.id)
			const inv = ids.length ? await db.from("campaign_inventory").select("*").in("trainer_id", ids) : { data: [], error: null }
			if (inv.error) throw inv.error
			this.trainers = t.data as TrainerRow[]
			this.pokemon = p.data as PokemonRow[]
			this.audit = a.data as AuditRow[]
			this.inventory = inv.data as InventoryRow[]
			this.names = Object.fromEntries(m.map((x) => [x.user_id, x.profile?.display_name ?? "?"]))
			this.error = null
		} catch (e) {
			this.error = friendlyError(e)
		}
	}

	private async run(p: PromiseLike<{ error: unknown }>): Promise<string | null> {
		const { error } = await p
		if (error) return friendlyError(error)
		this.soon()
		return null
	}

	pokemonOf = (trainerId: string) => this.pokemon.filter((p) => p.trainer_id === trainerId)
		.sort((a, b) => (a.location === "party" ? 0 : 1) - (b.location === "party" ? 0 : 1) || a.box - b.box || a.slot - b.slot)
	inventoryOf = (trainerId: string) => this.inventory.filter((i) => i.trainer_id === trainerId).sort((a, b) => a.item_id.localeCompare(b.item_id))
	ownerName = (t: TrainerRow) => t.owner_id ? (this.names[t.owner_id] ?? "Player") : "NPC"

	updateTrainer(id: string, patch: Partial<TrainerRow>) {
		return this.run(db.from("campaign_trainers").update(patch).eq("id", id))
	}
	deleteTrainer(id: string) {
		return this.run(db.from("campaign_trainers").delete().eq("id", id))
	}
	/** Deletes NPC trainers (ids, or every unused one when null); NPCs in a prepared/live encounter are kept. */
	async deleteNpcs(ids: string[] | null): Promise<{ error: string | null, count: number }> {
		const { data, error } = await db.rpc("delete_npcs", { _campaign: this.campaignId, _ids: ids })
		if (error) return { error: friendlyError(error), count: 0 }
		this.soon()
		return { error: null, count: data as number }
	}
	/** NPCs a prepared or live encounter still needs */
	async npcsInUse(): Promise<string[]> {
		const { data } = await db.rpc("npcs_in_use", { _campaign: this.campaignId })
		return (data ?? []) as string[]
	}
	updatePokemon(id: string, patch: Partial<PokemonRow>) {
		return this.run(db.from("campaign_pokemon").update(patch).eq("id", id))
	}
	deletePokemon(id: string) {
		return this.run(db.from("campaign_pokemon").delete().eq("id", id))
	}
	setItem(trainerId: string, itemId: string, quantity: number) {
		return this.run(quantity <= 0
			? db.from("campaign_inventory").delete().eq("trainer_id", trainerId).eq("item_id", itemId)
			: db.from("campaign_inventory").upsert({ trainer_id: trainerId, item_id: itemId, quantity }))
	}
	award(trainerIds: string[], amounts: { exp?: number, money?: number, pokemonExp?: number }) {
		return this.run(db.rpc("dm_award", {
			_campaign: this.campaignId, _trainers: trainerIds, _exp: amounts.exp ?? 0, _money: amounts.money ?? 0, _pokemon_exp: amounts.pokemonExp ?? 0,
		}))
	}
	heal(trainerIds: string[]) {
		return this.run(db.rpc("dm_heal", { _campaign: this.campaignId, _trainers: trainerIds }))
	}
	undo(auditId: number) {
		return this.run(db.rpc("undo_audit", { _id: auditId }))
	}
	async saveSettings(settings: CampaignSettingsRow): Promise<string | null> {
		const err = await this.run(db.from("campaigns").update({ settings }).eq("id", this.campaignId!))
		if (!err) {
			const m = sessionState.memberships.find((x) => x.campaign_id === this.campaignId)
			if (m) m.campaigns.settings = settings
		}
		return err
	}
}

export const dmConsole = new ConsoleState()
