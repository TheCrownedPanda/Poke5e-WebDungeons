<script lang="ts">
	// Pokédex entry, following the Tools module's Pokédex detail view (templates/pokedex.hbs):
	// unseen → locked "?"; seen → art, types, flavour text, habitat + rarity line; caught → full entry.
	// The DM always sees the full entry (marked as a preview) and can set the status for the viewed trainer.
	import { game } from "../store.svelte"
	import { popup } from "../popup.svelte"
	import { repo } from "../repo"
	import { dexLabel, fullInfo, seenLine, setStatus, statusOf, type Dex, type DexStatus } from "../tools/pokedex"
	import { typeColor } from "./types"

	let { id }: { id: string } = $props()
	let s = $derived(game.species(id))
	let dex = $derived<Dex>(game.trainer?.pokedex ?? { seen: [], caught: [] })
	let status = $derived(statusOf(dex, id))
	let shiny = $derived(!!(dex.shiny?.includes(id) || Object.values(game.trainer?.pokemon ?? {}).some((p) => p.speciesId === id && p.shiny)))
	let revealed = $derived(status !== "unseen" || game.isDm)
	let showFull = $derived(status === "caught" || game.isDm)
	let biomeNames = $derived(Object.fromEntries((game.data?.biomes ?? []).map((b) => [b.id, b.name])))
	let attribution = $state<{ author: string, link?: string } | null>(null)
	$effect(() => {
		attribution = null
		const path = (s?.media as { attribution?: string } | undefined)?.attribution
		if (path) fetch(path).then((r) => r.json()).then((a) => attribution = a.main ?? null).catch(() => {})
	})
	let full = $derived(s && showFull ? fullInfo(s as never, {
		abilities: (aid) => game.data?.abilities.get(aid),
		moves: (mid) => game.data?.moves.get(mid)?.name ?? mid,
		species: (sid) => game.species(sid)?.name ?? sid,
		evolutions: game.data?.evolutions ?? [],
	}) : null)
	const statusLabel: Record<DexStatus, string> = { caught: "Caught", seen: "Seen", unseen: "Not yet seen" }
	const art = $derived(s ? (shiny ? s.media.mainShiny ?? s.media.main : s.media.main) ?? s.media.sprite : undefined)

	const set = async (st: DexStatus) => {
		if (!game.trainer) return
		await repo.setPokedex(game.trainer.id, setStatus(dex, id, st) as never)
		await game.refresh()
	}
</script>

{#if s}
	<div class="entry">
		<div class="head">
			<span class="px num">#{dexLabel(s)}</span>
			<span class="status {status}">{statusLabel[status]}</span>
		</div>
		{#if !revealed}
			<div class="unknown px">?</div>
			<p class="hint">Nothing is known about this Pokémon yet. It is registered when you see one in an encounter or in another trainer's party.</p>
		{:else}
			{#if art}<img class="portrait" src={art} alt={s.name} />{/if}
			{#if attribution}<p class="hint">Art by {#if attribution.link}<button class="link" onclick={() => popup.open({ kind: "reference", path: attribution!.link!, title: `Art by ${attribution!.author}` })}>{attribution.author}</button>{:else}{attribution.author}{/if}</p>{/if}
			{#if dexLabel(s).startsWith("F")}<p class="hint">Fakémon (not an official Pokémon).</p>{/if}
			<p class="types">{#each s.type as t (t)}<span class="chip" style:background={typeColor(t)}>{t}</span>{/each}{#if shiny}<span class="shiny">✨ Shiny</span>{/if}</p>
			{#if (s as { description?: string }).description}<p class="flavor">{(s as { description?: string }).description}</p>{/if}
			<p class="habitat">{seenLine(s, biomeNames)}</p>
			{#if status === "unseen" && game.isDm}<p class="hint">Reference view: this Pokémon has not been seen yet.</p>{/if}

			{#if full}
				{#if status !== "caught"}<p class="hint">Reference view: players see this full entry once they catch it.</p>{/if}
				<h3 class="px">Overview</h3>
				<ul class="facts">
					<li><b>Size</b> {full.size}</li><li><b>SR</b> {full.sr}</li><li><b>Min level</b> {full.minLevel}</li>
					<li><b>AC</b> {full.ac}</li><li><b>Hit points</b> {full.hp}</li><li><b>Speed</b> {full.speeds}</li>
				</ul>
				<table class="scores"><thead><tr>{#each full.scores as sc (sc.key)}<th>{sc.key}</th>{/each}</tr></thead><tbody><tr>{#each full.scores as sc (sc.key)}<td>{sc.value} ({sc.mod})</td>{/each}</tr></tbody></table>
				<ul class="facts">
					<li><b>Skills</b> {full.skills}</li><li><b>Saving throws</b> {full.saves}</li><li><b>Senses</b> {full.senses}</li>
				</ul>
				<h3 class="px">Abilities</h3>
				<ul class="abilities">
					{#each full.abilities as a (a.id)}<li><button class="link" onclick={() => popup.open({ kind: "ability", id: a.id })}>{a.name}</button>{#if a.hidden} <em>(hidden)</em>{/if}: {a.description}</li>{/each}
				</ul>
				<h3 class="px">Moves</h3>
				<ul class="moves">
					{#each full.moveGroups as g (g.label)}
						<li><b>{g.label}:</b>
							{#if g.ids.length}{#each g.ids as mid, i (mid)}<button class="link" onclick={() => popup.open({ kind: "move", id: mid })}>{g.names[i]}</button>{#if i < g.ids.length - 1}, {/if}{/each}{:else}{g.names.join(", ")}{/if}
						</li>
					{/each}
				</ul>
				<h3 class="px">Breeding and range</h3>
				<ul class="facts">
					<li><b>Egg groups</b> {full.eggGroups}</li><li><b>Gender ratio</b> {full.gender}</li>
					<li><b>Native to</b> {full.native}</li><li><b>Found in</b> {full.regions}</li>
				</ul>
				{#if full.evolvesFrom.length}<p><b>Evolves from:</b> {#each full.evolvesFrom as e, i (e.id)}<button class="link" onclick={() => popup.open({ kind: "species", id: e.id })}>{e.text}</button>{#if i < full.evolvesFrom.length - 1}, {/if}{/each}</p>{/if}
				{#if full.evolvesInto.length}<p><b>Evolves into:</b> {#each full.evolvesInto as e, i (e.id + i)}<button class="link" onclick={() => popup.open({ kind: "species", id: e.id })}>{e.text}</button>{#if i < full.evolvesInto.length - 1}; {/if}{/each}</p>{/if}
			{/if}
		{/if}
		{#if game.isDm && game.trainer}
			<div class="gm">
				<span>Set status for {game.trainer.name}:</span>
				<button class="btn xs" onclick={() => set("unseen")}>Not seen</button>
				<button class="btn xs" onclick={() => set("seen")}>Seen</button>
				<button class="btn xs" onclick={() => set("caught")}>Caught</button>
			</div>
		{/if}
	</div>
{/if}

<style>
	.entry { display: flex; flex-direction: column; gap: 8px; }
	.head { display: flex; justify-content: space-between; align-items: center; }
	.num { font-size: 9px; color: var(--g-muted); }
	.status { font-size: 12px; padding: 2px 8px; border-radius: 999px; background: var(--g-panel-3); }
	.status.caught { background: var(--g-red-dark); }
	.status.seen { background: #2f7fd0; }
	.unknown { font-size: 64px; text-align: center; color: var(--g-line); padding: 30px 0; }
	.portrait { width: 200px; max-width: 60%; align-self: center; }
	.hint { margin: 0; color: var(--g-muted); font-size: 13px; }
	.types { margin: 0; display: flex; gap: 4px; align-items: center; flex-wrap: wrap; }
	.shiny { color: var(--g-gold); margin-left: 6px; }
	.flavor { margin: 0; font-style: italic; }
	.habitat { margin: 0; color: var(--g-sky); }
	h3 { font-size: 9px; color: var(--g-muted); text-transform: uppercase; margin: 6px 0 0; }
	.facts { list-style: none; margin: 0; padding: 0; display: grid; grid-template-columns: 1fr 1fr; gap: 2px 12px; font-size: 14px; }
	.facts b { color: var(--g-muted); font-weight: normal; margin-right: 4px; }
	.scores { width: 100%; border-collapse: collapse; font-size: 13px; text-align: center; }
	.scores th { font-family: var(--g-pixel); font-size: 7px; color: var(--g-muted); padding: 4px; }
	.scores td { padding: 4px; background: var(--g-panel-2); }
	.abilities, .moves { margin: 0; padding-left: 18px; font-size: 14px; display: flex; flex-direction: column; gap: 4px; }
	.link { all: unset; cursor: pointer; color: var(--g-sky); }
	.link:hover, .link:focus-visible { text-decoration: underline; }
	p { margin: 0; }
	.gm { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; padding: 8px; border: 2px dashed var(--g-red-dark); border-radius: 6px; font-size: 13px; }
	.xs { min-height: 28px; padding: 4px 8px; font-size: 7px; }
</style>
