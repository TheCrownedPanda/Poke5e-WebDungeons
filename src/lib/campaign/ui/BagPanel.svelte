<script lang="ts">
	import { game } from "../store.svelte"
	import { popup } from "../popup.svelte"

	let entries = $derived((game.trainer?.inventory ?? []).map((e) => ({ ...e, item: game.data?.items.get(e.itemId) })))
</script>

<section class="bag" aria-label="Bag">
	<p class="money px">₽ {game.trainer?.money.toLocaleString() ?? 0}</p>
	<ul class="items scroll">
		{#each entries as e (e.itemId)}
			<li>
				<img class="sprite" src={e.item?.media?.sprite ?? "/missingno.png"} alt="" width="32" height="32" />
				<button class="itemlink" onclick={() => popup.open({ kind: "item", id: e.itemId })}>{e.item?.name ?? e.itemId}</button>
				<span class="qty px">×{e.quantity}</span>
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
	.itemlink { all: unset; flex: 1; cursor: pointer; color: var(--g-text); }
	.itemlink:hover, .itemlink:focus-visible { text-decoration: underline; }
	li:has(.itemlink) { cursor: pointer; }
	.qty { font-size: 9px; color: var(--g-muted); }
	.empty { color: var(--g-muted); font-size: 9px; justify-content: center; padding: 24px; }
</style>
