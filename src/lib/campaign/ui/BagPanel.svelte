<script lang="ts">
	import { game } from "../store.svelte"
	import { popup } from "../popup.svelte"
	import { campaignDb as db, friendlyError } from "../supabase"

	let busy = $state(false)
	let error = $state<string | null>(null)
	/** owner request: players edit their own bag quantities any time (0 removes the item) */
	async function setQty(itemId: string, quantity: number) {
		const trainer = game.trainer
		if (!trainer || !Number.isFinite(quantity)) return
		const q = Math.max(0, Math.min(999, Math.round(quantity)))
		const name = game.data?.items.get(itemId)?.name ?? itemId
		if (q === 0 && !confirm(`Remove ${name} from your bag?`)) return
		busy = true
		const { error: err } = await db.rpc("set_item_quantity", { _trainer: trainer.id, _item: itemId, _quantity: q })
		error = err ? friendlyError(err) : null
		await game.refresh()
		busy = false
	}
	let entries = $derived((game.trainer?.inventory ?? []).map((e) => ({ ...e, item: game.data?.items.get(e.itemId) })))
</script>

<section class="bag" aria-label="Bag">
	<p class="money px">₽ {game.trainer?.money.toLocaleString() ?? 0}</p>
	{#if error}<p class="err">{error}</p>{/if}
	<ul class="items scroll">
		{#each entries as e (e.itemId)}
			<li>
				<img class="sprite" src={e.item?.media?.sprite ?? "/missingno.png"} alt="" width="32" height="32" />
				<button class="itemlink" onclick={() => popup.open({ kind: "item", id: e.itemId })}>{e.item?.name ?? e.itemId}</button>
				<span class="qty">
					<button class="step" disabled={busy} onclick={() => setQty(e.itemId, e.quantity - 1)} aria-label="One less {e.item?.name ?? e.itemId}">−</button>
					<input type="number" min="0" max="999" inputmode="numeric" value={e.quantity} disabled={busy} aria-label="How many {e.item?.name ?? e.itemId}"
						onchange={(ev) => { const n = ev.currentTarget.valueAsNumber; if (Number.isFinite(n)) setQty(e.itemId, n); else ev.currentTarget.value = String(e.quantity) }} />
					<button class="step" disabled={busy} onclick={() => setQty(e.itemId, e.quantity + 1)} aria-label="One more {e.item?.name ?? e.itemId}">+</button>
				</span>
			</li>
		{:else}
			<li class="empty px">Your bag is empty</li>
		{/each}
	</ul>
</section>

<style>
	.bag { display: flex; flex-direction: column; min-height: 0; flex: 1; padding: 10px; gap: 10px; }
	.money { margin: 0; font-size: 11px; color: var(--g-gold); padding: 10px; background: var(--g-panel-2); border: 2px solid var(--g-edge); border-radius: 4px; }
	.items { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 6px; }
	li { display: flex; align-items: center; gap: 10px; padding: 6px 10px; background: var(--g-panel-2); border: 2px solid var(--g-edge); border-radius: 4px; }
	.qty { display: flex; align-items: center; gap: 4px; flex: none; }
	.qty input { width: 52px; text-align: center; padding: 4px; }
	.step { width: 30px; height: 30px; border-radius: 4px; border: 2px solid var(--g-edge); background: var(--g-panel-3, #2a3048); color: var(--g-text); font-size: 16px; cursor: pointer; padding: 0; }
	.step:disabled { opacity: 0.5; }
	.err { margin: 0; color: var(--g-red); }
	.itemlink { all: unset; flex: 1; cursor: pointer; color: var(--g-text); }
	.itemlink:hover, .itemlink:focus-visible { text-decoration: underline; }
	li:has(.itemlink) { cursor: pointer; }
	.empty { color: var(--g-muted); font-size: 9px; justify-content: center; padding: 24px; }
</style>
