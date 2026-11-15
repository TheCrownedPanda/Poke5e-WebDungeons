<script lang="ts">
	import { game } from "../store.svelte"
	import type { OwnedPokemon } from "../types"
	import PokemonSlot from "./PokemonSlot.svelte"
	import { DRAG_TYPE, startDrag, readDrag } from "./drag"

	let { onselect }: { onselect: (p: OwnedPokemon) => void } = $props()

	let boxIndex = $state(0)
	let query = $state("")
	let typeFilter = $state("")
	let dragOver = $state(false)

	let boxes = $derived(game.trainer?.boxes ?? [])
	let box = $derived(boxes[Math.min(boxIndex, boxes.length - 1)])
	let searching = $derived(query.trim() !== "" || typeFilter !== "")

	/** While searching, look across every box; otherwise show the current box. */
	let shown = $derived.by(() => {
		const t = game.trainer
		if (!t || !box) return []
		const ids = searching ? boxes.flatMap((b) => b.pokemon) : box.pokemon
		const q = query.trim().toLowerCase()
		return ids.map((id) => t.pokemon[id]).filter((p) => {
			if (!p) return false
			const sp = game.species(p.speciesId)
			if (typeFilter && !sp?.type.includes(typeFilter)) return false
			return !q || game.pokemonName(p).toLowerCase().includes(q) || (sp?.name.toLowerCase().includes(q) ?? false)
		})
	})
	let types = $derived([...new Set([...(game.data?.species.values() ?? [])].flatMap((s) => s.type))].sort())

	const drop = (e: DragEvent) => {
		e.preventDefault()
		dragOver = false
		const id = readDrag(e)
		if (id) game.move(id, { area: "box", box: boxIndex })
	}
</script>

<section class="pc" aria-label="PC storage">
	<div class="box-nav">
		<button class="btn ghost" aria-label="Previous box" disabled={boxIndex === 0} onclick={() => boxIndex--}>◀</button>
		<span class="box-name px">{box?.name ?? "—"} <small>{box?.pokemon.length ?? 0}/{game.settings.boxSize}</small></span>
		{#if boxIndex < boxes.length - 1}
			<button class="btn ghost" aria-label="Next box" onclick={() => boxIndex++}>▶</button>
		{:else}
			<button class="btn ghost" aria-label="Add box" onclick={() => { game.addBox(); boxIndex = boxes.length }}>+</button>
		{/if}
	</div>
	<div class="filters">
		<input type="search" placeholder="Search all boxes" bind:value={query} aria-label="Search Pokémon in PC" />
		<select bind:value={typeFilter} aria-label="Filter by type">
			<option value="">Any type</option>
			{#each types as t (t)}<option value={t}>{t}</option>{/each}
		</select>
	</div>
	<div
		class="grid scroll"
		class:drag-over={dragOver}
		role="list"
		ondragover={(e) => { if (e.dataTransfer?.types.includes(DRAG_TYPE)) { e.preventDefault(); dragOver = true } }}
		ondragleave={() => dragOver = false}
		ondrop={drop}
	>
		{#each shown as p (p.id)}
			<div role="listitem"><PokemonSlot pokemon={p} compact {onselect} ondragstart={startDrag} /></div>
		{:else}
			<p class="empty px">{searching ? "No matches" : "Drag Pokémon here"}</p>
		{/each}
	</div>
</section>

<style>
	.pc { display: flex; flex-direction: column; min-height: 0; flex: 1; }
	.box-nav { display: flex; align-items: center; gap: 8px; padding: 10px; }
	.box-nav .btn { min-width: 40px; }
	.box-name {
		flex: 1;
		text-align: center;
		font-size: 10px;
		padding: 10px 6px;
		background: repeating-linear-gradient(45deg, var(--g-panel-3) 0 8px, var(--g-panel-2) 8px 16px);
		border: 2px solid var(--g-edge);
		border-radius: 4px;
	}
	.box-name small { color: var(--g-muted); font-size: 8px; }
	.filters { display: flex; gap: 8px; padding: 0 10px 10px; }
	.filters input { flex: 1; min-width: 0; }
	.filters select { text-transform: capitalize; }
	.grid {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(68px, 1fr));
		gap: 6px;
		padding: 10px;
		margin: 0 10px 10px;
		flex: 1;
		min-height: 160px;
		align-content: start;
		background: #141826;
		border: 2px solid var(--g-edge);
		border-radius: 6px;
	}
	.grid.drag-over { box-shadow: inset 0 0 0 2px var(--g-gold); }
	.empty { grid-column: 1 / -1; text-align: center; color: var(--g-muted); font-size: 9px; padding: 30px 0; }
</style>
