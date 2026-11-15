<script lang="ts">
	import { game } from "../store.svelte"
	import { battle } from "../battle.svelte"
	import type { OwnedPokemon } from "../types"
	import PokemonSlot from "./PokemonSlot.svelte"
	import { DRAG_TYPE, startDrag, readDrag } from "./drag"

	let { onselect }: { onselect: (p: OwnedPokemon) => void } = $props()
	let dropIndex = $state<number | null>(null)

	const drop = (e: DragEvent, index: number) => {
		e.preventDefault()
		const id = readDrag(e)
		dropIndex = null
		if (id) game.move(id, { area: "party" }, index)
	}
	const over = (e: DragEvent, index: number) => {
		if (!e.dataTransfer?.types.includes(DRAG_TYPE)) return
		e.preventDefault()
		dropIndex = index
	}
	let empties = $derived(Math.max(0, game.partyLimit - game.party.length))
</script>

<section class="panel party" aria-label="Party">
	<h2 class="panel-title">Party <span>{game.party.length}/{game.partyLimit}</span></h2>
	<ol class="list scroll">
		{#each game.party as p, i (p.id)}
			<li
				class:drop-before={dropIndex === i}
				ondragover={(e) => over(e, i)}
				ondragleave={() => dropIndex = null}
				ondrop={(e) => drop(e, i)}
			>
				<PokemonSlot pokemon={p} active={!!battle.current && Object.values(battle.current.active).includes(p.id)} {onselect} ondragstart={startDrag} />
			</li>
		{/each}
		{#each Array.from({ length: empties }, (_v, n) => n) as i (i)}
			<li
				class="empty"
				class:drop-before={dropIndex === game.party.length + i}
				ondragover={(e) => over(e, game.party.length + i)}
				ondragleave={() => dropIndex = null}
				ondrop={(e) => drop(e, game.party.length)}
			>
				<span class="ball" aria-hidden="true"></span>
				<span class="px">Empty</span>
			</li>
		{/each}
	</ol>
	<div class="actions">
		<button class="btn mint" disabled={!game.party.length} onclick={() => game.healAll()}>Heal all</button>
	</div>
</section>

<style>
	.party { display: flex; flex-direction: column; min-height: 0; }
	.list { list-style: none; margin: 0; padding: 10px; display: flex; flex-direction: column; gap: 8px; flex: 1; min-height: 0; }
	li { position: relative; }
	li.drop-before::before {
		content: "";
		position: absolute;
		left: 0; right: 0; top: -5px;
		height: 3px;
		background: var(--g-gold);
		border-radius: 2px;
	}
	.empty {
		display: flex;
		align-items: center;
		gap: 10px;
		min-height: 72px;
		padding: 0 14px;
		border: 2px dashed var(--g-line);
		border-radius: 6px;
		color: var(--g-muted);
		font-size: 9px;
	}
	.ball {
		width: 22px; height: 22px; border-radius: 50%;
		background: linear-gradient(var(--g-line) 0 45%, var(--g-edge) 45% 55%, var(--g-panel-3) 55%);
		border: 2px solid var(--g-edge);
		opacity: 0.6;
	}
	.actions { padding: 0 10px 10px; display: flex; gap: 8px; }
	.actions .btn { flex: 1; }
</style>
