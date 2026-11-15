<script lang="ts">
	// Offer a trade to another player: your Pokémon (party or PC), items and money for theirs (their party Pokémon and money).
	import { game } from "../store.svelte"
	import { campaignDb as db, friendlyError } from "../supabase"
	import { spriteOf } from "../gameData"

	type Friend = { trainer_id: string, name: string, party: { id: string, speciesId: string, nickname: string | null, level: number, shiny: boolean }[] }
	let { friend, onclose, ondone }: { friend: Friend, onclose: () => void, ondone: (msg: string) => void } = $props()
	let dialog: HTMLDialogElement
	let givePokemon = $state<string[]>([])
	let giveItems = $state<Record<string, number>>({})
	let giveMoney = $state(0)
	let wantPokemon = $state<string[]>([])
	let wantMoney = $state(0)
	let message = $state("")
	let error = $state<string | null>(null)
	let busy = $state(false)
	const mine = $derived(Object.values(game.trainer?.pokemon ?? {}))

	const send = async () => {
		if (!game.trainer) return
		busy = true
		const { error: e } = await db.rpc("propose_trade", {
			_from: game.trainer.id, _to: friend.trainer_id,
			_offer: { pokemon: givePokemon, items: Object.entries(giveItems).filter(([, q]) => q > 0).map(([itemId, quantity]) => ({ itemId, quantity })), money: giveMoney || 0 },
			_request: { pokemon: wantPokemon, items: [], money: wantMoney || 0 },
			_message: message,
		})
		busy = false
		if (e) return error = friendlyError(e)
		ondone(`Trade offer sent to ${friend.name}.`)
		dialog.close()
	}
	$effect(() => { dialog?.showModal() })
</script>

<dialog bind:this={dialog} class="td" onclose={onclose} aria-label="Trade">
	<header><h2 class="px">Trade with {friend.name}</h2><button class="btn ghost" onclick={() => dialog.close()} aria-label="Close">✕</button></header>
	<div class="body scroll">
		<section>
			<h3 class="px">You give</h3>
			<div class="mons">
				{#each mine as p (p.id)}
					<label class="mon" class:on={givePokemon.includes(p.id)}>
						<input type="checkbox" bind:group={givePokemon} value={p.id} />
						<img class="sprite" src={spriteOf(game.species(p.speciesId), p.shiny)} alt="" width="48" height="48" />
						<span>{game.pokemonName(p)} <small>Lv{p.level}</small></span>
					</label>
				{/each}
			</div>
			{#each game.trainer?.inventory ?? [] as i (i.itemId)}
				<label class="item">{game.data?.items.get(i.itemId)?.name} <small>(have {i.quantity})</small>
					<input type="number" min="0" max={i.quantity} value={giveItems[i.itemId] ?? 0} oninput={(e) => giveItems[i.itemId] = Math.min(i.quantity, Math.max(0, Number(e.currentTarget.value)))} />
				</label>
			{/each}
			<label class="item">Money ₽ <input type="number" min="0" max={game.trainer?.money ?? 0} bind:value={giveMoney} /></label>
		</section>
		<section>
			<h3 class="px">You get</h3>
			<div class="mons">
				{#each friend.party as p (p.id)}
					<label class="mon" class:on={wantPokemon.includes(p.id)}>
						<input type="checkbox" bind:group={wantPokemon} value={p.id} />
						<img class="sprite" src={spriteOf(game.species(p.speciesId), p.shiny)} alt="" width="48" height="48" />
						<span>{p.nickname || game.species(p.speciesId)?.name} <small>Lv{p.level}</small></span>
					</label>
				{:else}<p class="muted">You can only ask for Pokémon in their party.</p>{/each}
			</div>
			<label class="item">Money ₽ <input type="number" min="0" bind:value={wantMoney} /></label>
		</section>
		<label class="item msgl">Message <input bind:value={message} placeholder="Optional note" maxlength="140" /></label>
		{#if error}<p class="err">{error}</p>{/if}
	</div>
	<footer><button class="btn ghost" onclick={() => dialog.close()}>Cancel</button><button class="btn mint" disabled={busy || (!givePokemon.length && !Object.values(giveItems).some(Boolean) && !giveMoney && !wantPokemon.length && !wantMoney)} onclick={send}>Send offer</button></footer>
</dialog>

<style>
	.td { width: min(560px, calc(100vw - 24px)); max-height: calc(100dvh - 24px); padding: 0; color: var(--g-text); background: var(--g-panel); border: 2px solid var(--g-edge); box-shadow: 0 0 0 2px var(--g-sky); border-radius: 8px; flex-direction: column; }
	.td[open] { display: flex; }
	.td::backdrop { background: rgb(5 6 12 / 0.7); }
	header, footer { display: flex; justify-content: space-between; align-items: center; gap: 8px; padding: 10px 12px; }
	header { border-bottom: 2px solid var(--g-edge); }
	footer { border-top: 2px solid var(--g-edge); }
	h2 { font-size: 11px; margin: 0; }
	h3 { font-size: 8px; color: var(--g-muted); text-transform: uppercase; margin: 0 0 6px; }
	.body { padding: 12px; display: flex; flex-direction: column; gap: 14px; overflow-y: auto; }
	.mons { display: grid; grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); gap: 4px; }
	.mon { display: flex; align-items: center; gap: 4px; padding: 2px 6px; background: var(--g-panel-2); border: 2px solid var(--g-edge); border-radius: 4px; cursor: pointer; font-size: 13px; }
	.mon.on { box-shadow: 0 0 0 2px var(--g-gold); }
	.mon img { width: 40px; height: 40px; }
	.mon small, .item small { color: var(--g-muted); }
	.item { display: flex; align-items: center; justify-content: space-between; gap: 8px; font-size: 14px; padding: 2px 0; }
	.item input { width: 90px; min-height: 30px; padding: 2px 6px; }
	.msgl input { width: auto; flex: 1; }
	.muted { color: var(--g-muted); margin: 0; font-size: 13px; }
	.err { margin: 0; padding: 6px 10px; background: var(--g-red-dark); border-radius: 4px; }
</style>
