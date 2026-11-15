<script lang="ts">
	// Prepared encounters (draft → launch to players → end) and encounter tables (saved generator setups).
	import { game } from "../store.svelte"
	import { dmConsole } from "../console.svelte"
	import { encounterState as es, type EncounterRow, type GeneratorConfig } from "../encounters.svelte"
	import { spriteOf } from "../gameData"
	import type { OwnedPokemon } from "../types"

	let { onroll, onrun }: { onroll: (config: GeneratorConfig) => void, onrun: (id: string) => void } = $props()

	let open = $state<string | null>(null)
	let preview = $state<OwnedPokemon[]>([])
	let picking = $state<Record<string, string[]>>({})
	const playerTrainers = $derived(dmConsole.trainers.filter((t) => t.owner_id))
	const byStatus = (st: EncounterRow["status"]) => es.encounters.filter((e) => e.status === st)

	const toggle = async (e: EncounterRow) => {
		if (open === e.id) { open = null; return }
		open = e.id
		preview = await es.pokemonOf(e.id)
		picking[e.id] ??= e.participants.length ? [...e.participants] : playerTrainers.map((t) => t.id)
	}
	const launch = async (e: EncounterRow) => {
		await es.update(e.id, { status: "active", participants: picking[e.id] ?? [] })
		onrun(e.id)
	}
	const end = (e: EncounterRow) => es.update(e.id, { status: "ended" })
	const remove = async (e: EncounterRow) => {
		if (confirm(`Delete “${e.title}”? Its unowned Pokémon will be removed by Clean Up.`)) await es.remove(e.id)
	}
	const names = (ids: string[]) => ids.map((id) => dmConsole.trainers.find((t) => t.id === id)?.name ?? "?").join(", ")
</script>

<div class="saved">
	{#each [["active", "Live now"], ["draft", "Prepared"], ["ended", "Finished"]] as const as [st, label] (st)}
		{#if byStatus(st).length}
			<h3 class="px">{label}</h3>
			<ul>
				{#each byStatus(st) as e (e.id)}
					<li class:live={st === "active"}>
						<button class="head" onclick={() => toggle(e)} aria-expanded={open === e.id}>
							<span class="chip" style:background={e.kind === "trainer" ? "var(--g-red-dark)" : "#23a876"}>{e.kind}</span>
							<span class="t">{e.title}</span>
							{#if e.participants.length}<small>{names(e.participants)}</small>{/if}
						</button>
						{#if open === e.id}
							<div class="body">
								<div class="mons">
									{#each preview as p (p.id)}
										<span class="mon"><img class="sprite" src={spriteOf(game.species(p.speciesId), p.shiny)} alt="" width="40" height="40" />{game.species(p.speciesId)?.name} <b class="px">Lv{p.level}</b></span>
									{:else}<span class="muted">No Pokémon (caught or cleaned up).</span>{/each}
								</div>
								{#if e.prize_money}<p>Prize money: ₽{e.prize_money.toLocaleString()}</p>{/if}
								{#if st === "draft"}
									<fieldset class="who">
										<legend class="px">Players</legend>
										{#each playerTrainers as t (t.id)}
											<label><input type="checkbox" bind:group={picking[e.id]} value={t.id} /> {t.name}</label>
										{/each}
									</fieldset>
								{/if}
								<div class="row">
									{#if st === "draft"}<button class="btn mint small" disabled={!(picking[e.id]?.length)} onclick={() => launch(e)}>▶ Launch</button>{/if}
									{#if st === "active"}<button class="btn red small" onclick={() => onrun(e.id)}>⚔ Run battle</button><button class="btn ghost small" onclick={() => end(e)} title="End without awards">■ End</button>{/if}
									{#if st === "ended"}<button class="btn small" onclick={() => es.update(e.id, { status: "draft" })}>↺ Reuse</button>{/if}
									<button class="btn ghost small" onclick={() => remove(e)}>Delete</button>
								</div>
							</div>
						{/if}
					</li>
				{/each}
			</ul>
		{/if}
	{/each}
	{#if !es.encounters.length}<p class="muted">No encounters yet. Generate one, or build a trainer.</p>{/if}

	<h3 class="px">Encounter tables</h3>
	{#if es.tables.length}
		<ul>
			{#each es.tables as t (t.id)}
				<li class="table">
					<span class="t">{t.name}</span>
					<small>{[game.data?.biomes.find((b) => b.id === t.config.biome)?.name, t.config.regionName, t.config.type, t.config.difficulty].filter(Boolean).join(" · ")}</small>
					<button class="btn sky small" onclick={() => onroll(t.config)}>Use</button>
					<button class="btn ghost small" onclick={() => es.deleteTable(t.id)} aria-label="Delete table">✕</button>
				</li>
			{/each}
		</ul>
	{:else}
		<p class="muted">Save a generator setup as a table (e.g. “Route 1”) to roll it again later.</p>
	{/if}
</div>

<style>
	.saved { display: flex; flex-direction: column; gap: 8px; padding: 12px; }
	h3 { font-size: 9px; color: var(--g-muted); text-transform: uppercase; margin: 8px 0 0; }
	ul { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 6px; }
	li { background: var(--g-panel-2); border: 2px solid var(--g-edge); border-radius: 6px; }
	li.live { box-shadow: 0 0 0 2px var(--g-mint); }
	.head { all: unset; cursor: pointer; display: flex; align-items: center; gap: 8px; padding: 8px 10px; width: 100%; box-sizing: border-box; flex-wrap: wrap; }
	.head:focus-visible { outline: 2px solid var(--g-gold); }
	.t { font-weight: 700; flex: 1; }
	small, .muted { color: var(--g-muted); }
	.body { padding: 0 10px 10px; display: flex; flex-direction: column; gap: 8px; }
	.body p { margin: 0; }
	.mons { display: flex; flex-wrap: wrap; gap: 6px; }
	.mon { display: flex; align-items: center; gap: 4px; padding-right: 8px; background: var(--g-panel); border-radius: 4px; font-size: 14px; }
	.mon b { font-size: 7px; color: var(--g-gold); font-weight: normal; }
	.who { border: 2px solid var(--g-line); border-radius: 4px; padding: 6px 10px; display: flex; flex-wrap: wrap; gap: 4px 14px; margin: 0; }
	.who legend { font-size: 7px; color: var(--g-muted); }
	.row { display: flex; gap: 6px; flex-wrap: wrap; }
	.small { min-height: 32px; padding: 6px 10px; font-size: 8px; }
	.table { display: flex; align-items: center; gap: 8px; padding: 6px 10px; flex-wrap: wrap; }
</style>
