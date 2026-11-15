<script lang="ts">
	// Pick a trainer icon from the ~1,500 local trainer sprites (static/assets/trainers, from Pokémon Showdown).
	let { value = "", onpick }: { value?: string, onpick: (id: string) => void } = $props()

	let all = $state<string[]>([])
	let query = $state("")
	let limit = $state(120)
	$effect(() => {
		fetch("/assets/trainers/index.json").then((r) => r.json()).then((d) => all = d.sprites ?? []).catch(() => all = [])
	})
	let shown = $derived(all.filter((n) => !query.trim() || n.includes(query.trim().toLowerCase().replace(/\s+/g, "-"))))
</script>

<div class="picker">
	<input type="search" bind:value={query} placeholder="Search {all.length} trainers… (e.g. lass, ace, misty, gen4)" oninput={() => limit = 120} aria-label="Search trainer icons" />
	<ul class="grid scroll">
		{#each shown.slice(0, limit) as id (id)}
			<li>
				<button class:on={id === value} onclick={() => onpick(id)} title={id}>
					<img src="/assets/trainers/{id}.png" alt="" width="80" height="80" loading="lazy" />
					<span class="nm">{id}</span>
				</button>
			</li>
		{/each}
	</ul>
	{#if shown.length > limit}<button class="btn ghost more" onclick={() => limit += 240}>Show more ({shown.length - limit} left)</button>{/if}
	{#if !shown.length}<p class="muted">No trainer matches “{query}”.</p>{/if}
</div>

<style>
	.picker { display: flex; flex-direction: column; gap: 8px; }
	.grid { list-style: none; margin: 0; padding: 4px; display: grid; grid-template-columns: repeat(auto-fill, minmax(84px, 1fr)); gap: 6px; max-height: 320px; overflow-y: auto; background: #141826; border: 2px solid var(--g-edge); border-radius: 6px; }
	.grid button { all: unset; box-sizing: border-box; cursor: pointer; display: flex; flex-direction: column; align-items: center; gap: 2px; padding: 4px 2px; width: 100%; border-radius: 6px; background: var(--g-panel-2); border: 2px solid transparent; }
	.grid button:hover, .grid button:focus-visible { border-color: var(--g-sky); }
	.grid button.on { border-color: var(--g-gold); box-shadow: 0 0 0 2px var(--g-gold); }
	.grid img { width: 100%; aspect-ratio: 1; height: auto; image-rendering: pixelated; }
	.grid .nm { font-size: 11px; line-height: 1.2; color: var(--g-muted); text-align: center; word-break: break-word; }
	.grid button.on .nm { color: var(--g-gold); }
	.more { align-self: center; }
	.muted { color: var(--g-muted); margin: 0; }
</style>
