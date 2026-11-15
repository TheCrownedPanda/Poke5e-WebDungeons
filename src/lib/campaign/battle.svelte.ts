// Live battle state for the battle screen (players and DM). The server decides what each viewer may see
// (encounter_view filters opponents by the DM's "reveal" settings); every change arrives through Realtime.
import { campaignDb as db, friendlyError } from "./supabase"
import { repo } from "./repo"
import type { Attributes, KnownMove } from "./types"

export type InitiativeEntry = { pokemonId: string, trainerId: string | null, side: "player" | "enemy", total: number | null }
export type EnemyView = {
	id: string, speciesId: string, nickname: string | null, shiny: boolean, status: string[], trainerId: string | null,
	level: number | null, hp: { current: number, max: number } | { fainted: boolean }, moves: KnownMove[] | null,
	dex: number | null, caught: boolean,
}
export type AllyView = {
	trainerId: string, trainerName: string, ownerId: string | null,
	active: { id: string, speciesId: string, nickname: string | null, shiny: boolean, level: number, hp: { current: number, max: number }, dex: number } | null,
}
export type EncounterState = {
	id: string, campaign_id: string, kind: "wild" | "trainer", title: string, status: "draft" | "active" | "ended",
	biome: string | null, npc_trainer_id: string | null, participants: string[],
	reveal: { hp?: boolean, level?: boolean, moves?: boolean, dc?: boolean }, prize_money: number, log: string[],
	initiative: InitiativeEntry[], turn: number, round: number, active: Record<string, string>,
	fought: string[], defeated: string[], caught: { pokemonId: string, trainerId: string }[],
}
export type BattleView = { encounter: EncounterState, npcName: string | null, npcAvatar?: string | null, enemies: EnemyView[], allies: AllyView[] }
export type CatchDcs = Record<string, { dc: number, auto: number, override: boolean }>

export const hasHp = (hp: EnemyView["hp"]): hp is { current: number, max: number } => "current" in hp
export const initiativeMod = (attrs: Pick<Attributes, "dex"> | { dex: number }) => Math.floor((attrs.dex - 10) / 2)

/** Initiative order: highest total first; Pokémon still waiting on a roll go last in listed order. */
export function initiativeOrder(entries: InitiativeEntry[]): InitiativeEntry[] {
	return entries.map((e, i) => ({ e, i }))
		.sort((a, b) => (b.e.total ?? -Infinity) - (a.e.total ?? -Infinity) || a.i - b.i)
		.map(({ e }) => e)
}

let seq = 0

class BattleState {
	campaignId = $state<string | null>(null)
	/** encounters this viewer can see that are live */
	live = $state<EncounterState[]>([])
	openId = $state<string | null>(null)
	view = $state<BattleView | null>(null)
	dcs = $state<CatchDcs>({})
	error = $state<string | null>(null)
	private channel: ReturnType<typeof db.channel> | null = null
	private timer: ReturnType<typeof setTimeout> | undefined

	get current(): EncounterState | null { return this.view?.encounter ?? null }

	async watch(campaignId: string) {
		if (this.campaignId === campaignId && this.channel) return
		this.stop()
		this.campaignId = campaignId
		await this.reloadLive()
		this.channel = db.channel(`battle:${campaignId}:${++seq}`)
			.on("postgres_changes", { event: "*", schema: "public", table: "campaign_encounters", filter: `campaign_id=eq.${campaignId}` }, () => this.soon())
			.subscribe((status) => { if (status === "SUBSCRIBED") this.soon() })
	}

	stop() {
		if (this.channel) void db.removeChannel(this.channel)
		this.channel = null
	}

	private soon() {
		clearTimeout(this.timer)
		this.timer = setTimeout(() => void this.refresh(), 100)
	}

	private async reloadLive() {
		if (!this.campaignId) return
		const { data } = await db.from("campaign_encounters").select("*").eq("campaign_id", this.campaignId).eq("status", "active").order("created_at")
		this.live = (data ?? []) as EncounterState[]
	}

	async refresh() {
		await this.reloadLive()
		// Players are taken straight into their live encounter; the DM opens one explicitly.
		if (this.openId && !this.live.some((e) => e.id === this.openId) && this.view?.encounter.status !== "ended") {
			const still = await db.from("campaign_encounters").select("status").eq("id", this.openId).maybeSingle()
			if (!still.data) this.openId = null
		}
		if (!this.openId) { this.view = null; return }
		const [v, d] = await Promise.all([
			db.rpc("encounter_view", { _encounter: this.openId }),
			db.rpc("encounter_catch_dcs", { _encounter: this.openId }),
		])
		if (v.error) { this.error = friendlyError(v.error); return }
		this.view = v.data as BattleView
		this.dcs = (d.data ?? {}) as CatchDcs
		this.error = null
	}

	async open(id: string | null) {
		this.openId = id
		await this.refresh()
	}

	private async call(fn: string, args: Record<string, unknown>): Promise<{ data?: unknown, error?: string }> {
		const { data, error } = await db.rpc(fn, args)
		if (error) return { error: friendlyError(error) }
		this.soon()
		return { data }
	}

	start() { return this.call("start_battle", { _encounter: this.openId }) }
	setInitiative(pokemonId: string, total: number | null) { return this.call("set_initiative", { _encounter: this.openId, _pokemon: pokemonId, _total: total }) }
	nextTurn(step = 1) { return this.call("next_turn", { _encounter: this.openId, _step: step }) }
	switchTo(trainerId: string, pokemonId: string) { return this.call("switch_pokemon", { _encounter: this.openId, _trainer: trainerId, _pokemon: pokemonId }) }
	damage(target: string, amount: number, note?: string) { return this.call("encounter_damage", { _encounter: this.openId, _target: target, _amount: amount, _note: note ?? null }) }
	capture(trainerId: string, target: string, ball: string, roll: number) {
		return this.call("attempt_capture", { _encounter: this.openId, _trainer: trainerId, _target: target, _ball: ball, _roll: roll }) as Promise<{ data?: { caught: boolean, dc: number, placed?: string }, error?: string }>
	}
	setDc(pokemonId: string, dc: number | null) { return this.call("set_catch_dc", { _encounter: this.openId, _pokemon: pokemonId, _dc: dc }) }
	async reveal(patch: Partial<EncounterState["reveal"]>) {
		const r = { ...this.current?.reveal, ...patch }
		const { error } = await db.from("campaign_encounters").update({ reveal: r }).eq("id", this.openId!)
		this.soon()
		return error ? friendlyError(error) : null
	}
	end(awards: { trainerId: string, money: number, pokemon: { id: string, exp: number }[] }[]) {
		return this.call("end_encounter", { _encounter: this.openId, _awards: awards })
	}
	/** Spending PP on your own Pokémon uses the normal player-editable update. */
	async spendPp(pokemon: Parameters<typeof repo.updatePokemon>[0]) { await repo.updatePokemon(pokemon) }
}

export const battle = new BattleState()
