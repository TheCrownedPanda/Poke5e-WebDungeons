<script lang="ts">
	// Friends menu (owner: players see each other "via a friends menu"): other trainers with their party (or more,
	// per the DM's visibility setting), and trades between players (DM approval optional).
	import { game } from "../store.svelte"
	import { sessionState as s } from "../session.svelte"
	import { campaignDb as db, friendlyError } from "../supabase"
	import { popup } from "../popup.svelte"
	import { spriteOf } from "../gameData"
	import { trainerIcon } from "../trainerSheet"
	import TradeDialog from "./TradeDialog.svelte"

	type Summary = { trainer_id: string, owner_id: string, name: string, level: number, party: { id: string, speciesId: string, nickname: string | null, level: number, shiny: boolean }[], full_access: boolean, avatar: string | null }
	type Trade = { id: string, from_trainer: string, to_trainer: string, offer: Side, request: Side, message: string, status: string, created_at: string }
	type Side = { pokemon?: string[], items?: { itemId: string, quantity: number }[], money?: number }

	let friends = $state<Summary[]>([])
	let trades = $state<Trade[]>([])
	let names = $state<Record<string, string>>({})
	let tradingWith = $state<Summary | null>(null)
	let msg = $state<string | null>(null)
	let channel: ReturnType<typeof db.channel> | null = null

	async function load() {
		if (!s.currentId) return
		const [f, t] = await Promise.all([
			db.rpc("campaign_trainer_summaries", { _campaign: s.currentId }),
			db.from("campaign_trades").select("*").eq("campaign_id", s.currentId).order("created_at", { ascending: false }).limit(30),
		])
		friends = ((f.data ?? []) as Summary[]).filter((x) => x.trainer_id !== game.trainer?.id)
		trades = (t.data ?? []) as Trade[]
		names = Object.fromEntries(((f.data ?? []) as Summary[]).map((x) => [x.trainer_id, x.name]))
	}
	$effect(() => {
		void s.currentId; void game.trainer?.id
		void load()
		channel = db.channel(`trades:${s.currentId}:${Math.random()}`)
			.on("postgres_changes", { event: "*", schema: "public", table: "campaign_trades", filter: `campaign_id=eq.${s.currentId}` }, () => { void load(); void game.refresh() })
			.subscribe()
		return () => { if (channel) void db.removeChannel(channel) }
	})

	const mine = (t: Trade) => t.from_trainer === game.trainer?.id
	const forMe = (t: Trade) => t.to_trainer === game.trainer?.id
	const sideText = (side: Side, pokemonNames: Map<string, string>) => [
		...(side.pokemon ?? []).map((id) => pokemonNames.get(id) ?? "a Pokémon"),
		...(side.items ?? []).map((i) => `${i.quantity}× ${game.data?.items.get(i.itemId)?.name ?? i.itemId}`),
		...(side.money ? [`₽${side.money.toLocaleString()}`] : []),
	].join(", ") || "nothing"
	let pokemonNames = $derived(new Map([
		...Object.values(game.trainer?.pokemon ?? {}).map((p) => [p.id, game.pokemonName(p)] as [string, string]),
		...friends.flatMap((f) => f.party.map((p) => [p.id, p.nickname || game.species(p.speciesId)?.name || p.speciesId] as [string, string])),
	]))
	const act = async (fn: string, args: Record<string, unknown>) => {
		const { data, error } = await db.rpc(fn, args)
		msg = error ? friendlyError(error) : data === "accepted" ? "Accepted. Waiting for the DM to approve." : data === "completed" ? "Trade complete!" : null
		await load(); await game.refresh()
	}
</script>

<section class="friends" aria-label="Friends">
	{#if msg}<p class="msg">{msg}</p>{/if}
	{#if trades.some((t) => t.status === "proposed" || t.status === "accepted")}
		<h3 class="px">Trades</h3>
		<ul class="trades">
			{#each trades.filter((t) => t.status === "proposed" || t.status === "accepted") as t (t.id)}
				<li>
					<p><b>{names[t.from_trainer] ?? "?"}</b> offers {sideText(t.offer, pokemonNames)} for {sideText(t.request, pokemonNames)} from <b>{names[t.to_trainer] ?? "?"}</b></p>
					{#if t.message}<p class="muted">“{t.message}”</p>{/if}
					<div class="row">
						{#if t.status === "accepted"}<span class="muted">Waiting for the DM to approve…</span>{/if}
						{#if forMe(t) && t.status === "proposed"}
							<button class="btn mint xs" onclick={() => act("respond_trade", { _trade: t.id, _accept: true })}>Accept</button>
							<button class="btn ghost xs" onclick={() => act("respond_trade", { _trade: t.id, _accept: false })}>Decline</button>
						{/if}
						{#if mine(t)}<button class="btn ghost xs" onclick={() => act("cancel_trade", { _trade: t.id })}>Cancel</button>{/if}
					</div>
				</li>
			{/each}
		</ul>
	{/if}

	<h3 class="px">Trainers</h3>
	<ul class="list scroll">
		{#each friends as f (f.trainer_id)}
			<li>
				<div class="who">
					{#if trainerIcon({ avatar: f.avatar })}<img class="icon" src={trainerIcon({ avatar: f.avatar })} alt="" width="48" height="48" />{/if}
					<span><b>{f.name}</b> <small class="px">Lv{f.level}</small></span>
					{#if game.trainer && !game.isDm}<button class="btn sky xs" onclick={() => tradingWith = f}>Trade</button>{/if}
				</div>
				<div class="party">
					{#each f.party as p (p.id)}
						<button class="mon" onclick={() => popup.open({ kind: "species", id: p.speciesId })} title="{p.nickname || game.species(p.speciesId)?.name} Lv{p.level}">
							<img class="sprite" src={spriteOf(game.species(p.speciesId), p.shiny)} alt="" width="40" height="40" />
						</button>
					{:else}<span class="muted">{f.full_access ? "No Pokémon in the party." : "Their team is private."}</span>{/each}
				</div>
			</li>
		{:else}
			<li class="muted">No other trainers yet.</li>
		{/each}
	</ul>
</section>

{#if tradingWith}<TradeDialog friend={tradingWith} onclose={() => tradingWith = null} ondone={(m) => { msg = m; void load() }} />{/if}

<style>
	.friends { display: flex; flex-direction: column; min-height: 0; flex: 1; padding: 10px; gap: 8px; }
	h3 { font-size: 8px; color: var(--g-muted); text-transform: uppercase; margin: 4px 0 0; }
	.msg { margin: 0; padding: 6px 10px; background: var(--g-panel-3); border-radius: 4px; font-size: 13px; }
	.trades, .list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 6px; }
	.trades li { background: color-mix(in srgb, var(--g-gold) 12%, var(--g-panel-2)); border: 2px solid var(--g-edge); border-radius: 6px; padding: 8px; display: flex; flex-direction: column; gap: 4px; font-size: 14px; }
	.trades p { margin: 0; }
	.list li { background: var(--g-panel-2); border: 2px solid var(--g-edge); border-radius: 6px; padding: 6px 8px; display: flex; flex-direction: column; gap: 4px; }
	.who { display: flex; align-items: center; gap: 8px; }
	.who span { flex: 1; }
	.who small { color: var(--g-gold); font-size: 7px; }
	.icon { width: 48px; height: 48px; image-rendering: pixelated; }
	.party { display: flex; flex-wrap: wrap; gap: 2px; }
	.mon { all: unset; cursor: pointer; border-radius: 4px; }
	.mon:hover, .mon:focus-visible { background: var(--g-panel-3); }
	.mon img { width: 40px; height: 40px; }
	.row { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; }
	.xs { min-height: 28px; padding: 4px 8px; font-size: 7px; }
	.muted { color: var(--g-muted); font-size: 13px; margin: 0; }
</style>
