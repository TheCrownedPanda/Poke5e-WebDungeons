<script lang="ts">
	import { game } from "../store.svelte"
	import { Url } from "$lib/site/url"

	let entries = $derived((game.trainer?.inventory ?? []).map((e) => ({ ...e, item: game.data?.items.get(e.itemId) })))
</script>

<section class="bag" aria-label="Bag">
	<p class="money px">₽ {game.trainer?.money.toLocaleString() ?? 0}</p>
	<ul class="items scroll">
		{#each entries as e (e.itemId)}
			<li>
				<img class="sprite" src={e.item?.media?.sprite ?? "/missingno.png"} alt="" width="32" height="32" />
				<a href={Url.items(e.itemId)} target="_blank" rel="noreferrer">{e.item?.name ?? e.itemId}</a>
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
	li a { flex: 1; color: var(--g-text); text-decoration: none; }
	li a:hover { text-decoration: underline; }
	.qty { font-size: 9px; color: var(--g-muted); }
	.empty { color: var(--g-muted); font-size: 9px; justify-content: center; padding: 24px; }
</style>
