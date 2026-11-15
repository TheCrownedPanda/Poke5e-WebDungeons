<script lang="ts">
	import { game } from "../store.svelte"
	import { spriteOf } from "../gameData"
	import { popup } from "../popup.svelte"

	let filter = $state<"all" | "seen" | "caught">("seen")
	let dex = $derived(game.trainer?.pokedex ?? { seen: [], caught: [] })
	let list = $derived(
		[...(game.data?.species.values() ?? [])]
			.filter((s) => filter === "all" || (filter === "seen" ? dex.seen.includes(s.id) : dex.caught.includes(s.id)))
			.sort((a, b) => a.number - b.number),
	)
</script>

<section class="dex" aria-label="Pokédex">
	<div class="counts px">
		<span>Seen <b>{dex.seen.length}</b></span>
		<span>Caught <b>{dex.caught.length}</b></span>
	</div>
	<div class="tabs" role="radiogroup" aria-label="Show">
		{#each ["seen", "caught", "all"] as const as f (f)}
			<button class="btn" class:sky={filter === f} role="radio" aria-checked={filter === f} onclick={() => filter = f}>{f}</button>
		{/each}
	</div>
	<ul class="grid scroll">
		{#each list as s (s.id)}
			{@const seen = dex.seen.includes(s.id)}
			<li>
				<button onclick={() => popup.open({ kind: "species", id: s.id })} class:unseen={!seen} title={seen ? s.name : "???"}>
					<img class="sprite" src={spriteOf(s, false)} alt="" width="96" height="96" loading="lazy" />
					<span class="num px">#{String(s.number).padStart(3, "0")}</span>
					{#if dex.caught.includes(s.id)}<span class="caught" aria-label="Caught">●</span>{/if}
				</button>
			</li>
		{/each}
	</ul>
</section>

<style>
	.dex { display: flex; flex-direction: column; min-height: 0; flex: 1; padding: 10px; gap: 10px; }
	.counts { display: flex; justify-content: space-between; font-size: 9px; color: var(--g-muted); }
	.counts b { color: var(--g-gold); }
	.tabs { display: flex; gap: 6px; }
	.tabs .btn { flex: 1; min-height: 34px; padding: 6px; font-size: 8px; }
	.grid { list-style: none; margin: 0; padding: 0; display: grid; grid-template-columns: repeat(auto-fill, minmax(64px, 1fr)); gap: 6px; }
	.grid button { all: unset; box-sizing: border-box; cursor: pointer; width: 100%; position: relative; display: block; background: var(--g-panel-2); border: 2px solid var(--g-edge); border-radius: 4px; aspect-ratio: 1; }
	.grid img { width: 100%; height: auto; }
	.unseen img { filter: brightness(0) opacity(0.5); }
	.num { position: absolute; bottom: 2px; left: 3px; font-size: 6px; color: var(--g-muted); }
	.caught { position: absolute; top: 2px; right: 4px; color: var(--g-red); font-size: 10px; }
</style>
