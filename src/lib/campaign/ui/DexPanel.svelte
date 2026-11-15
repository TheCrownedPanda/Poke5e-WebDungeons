<script lang="ts">
	// Pokédex, modelled on TheCrownedPanda/Pokemon5e-Tools-Module (templates/pokedex.hbs + scripts/pokedex-app.js):
	// counts, NEW ENTRY banner, scanner (the opponents of a live battle), search + status filter, tiles; the DM views
	// any trainer, registers owned Pokémon (one/all) and clears (one/all). Tapping a tile opens the entry in-window.
	import { untrack } from "svelte"
	import { game } from "../store.svelte"
	import { battle } from "../battle.svelte"
	import { popup } from "../popup.svelte"
	import { spriteOf } from "../gameData"
	import { counts, dexLabel, forceRegister, mergeDexes, registerOwned, statusOf, type Dex } from "../tools/pokedex"
	import { campaignDb as db } from "../supabase"
	import { repo, rowToPokemon, type PokemonRow } from "../repo"

	let search = $state("")
	let statusFilter = $state<"all" | "seen" | "caught" | "unseen">("all")
	let msg = $state<string | null>(null)

	let dex = $derived<Dex>(game.trainer?.pokedex ?? { seen: [], caught: [] })
	let ownedShiny = $derived(new Set(Object.values(game.trainer?.pokemon ?? {}).filter((p) => p.shiny).map((p) => p.speciesId)))
	let shinySet = $derived(new Set([...(dex.shiny ?? []), ...ownedShiny]))
	let species = $derived([...(game.data?.species.values() ?? [])]
		.filter((s) => game.settings.includeFakemon || !dexLabel(s).startsWith("F") || dex.seen.includes(s.id))
		.sort((a, b) => (dexLabel(a).startsWith("F") ? 10000 : a.number) - (dexLabel(b).startsWith("F") ? 10000 : b.number)))
	let c = $derived(counts(dex))

	// NEW ENTRY banner: species registered since this device last looked at this trainer's Pokédex.
	const lastKey = () => `table-companion:dex-seen:${game.trainer?.id}`
	let lastSeen = $state<string[] | null>(null)
	$effect(() => {
		// Only re-runs when the viewed trainer changes; reading/writing lastSeen here must not loop.
		const id = game.trainer?.id
		untrack(() => {
			let stored: string[] | null = null
			try { stored = JSON.parse(localStorage.getItem(`table-companion:dex-seen:${id}`) ?? "null") } catch { stored = null }
			if (stored === null) acknowledge()
			else lastSeen = stored
		})
	})
	let fresh = $derived(lastSeen ? dex.seen.filter((id) => !lastSeen!.includes(id)) : [])
	function acknowledge() {
		lastSeen = [...dex.seen]
		try { localStorage.setItem(lastKey(), JSON.stringify(lastSeen)) } catch { /* ignore */ }
	}

	// Scanner: the Pokémon "in view" are the opponents of the live battle this trainer is in.
	let field = $derived(battle.view ? [...new Map(battle.view.enemies.map((e) => [e.speciesId, e])).values()] : [])

	let tiles = $derived(species.filter((s) => {
		const st = statusOf(dex, s.id)
		if (statusFilter !== "all" && st !== statusFilter) return false
		const q = search.trim().toLowerCase()
		if (!q) return true
		const known = st !== "unseen" || game.isDm
		return dexLabel(s).includes(q) || (known && s.name.toLowerCase().includes(q))
	}))

	// ---- DM tools
	async function ownedOf(trainerId: string) {
		const { data } = await db.from("campaign_pokemon").select("*").eq("trainer_id", trainerId)
		return ((data ?? []) as PokemonRow[]).map(rowToPokemon)
	}
	async function registerOwnedFor(scope: "one" | "all") {
		const ids = scope === "one" ? [game.trainer!.id] : game.trainers.filter((t) => t.owner_id).map((t) => t.id)
		for (const id of ids) {
			const row = game.trainers.find((t) => t.id === id)
			const current = (id === game.trainer?.id ? dex : row?.pokedex ?? { seen: [], caught: [] }) as Dex
			await repo.setPokedex(id, registerOwned(current, await ownedOf(id)) as never)
		}
		msg = `Owned Pokémon registered as caught for ${ids.length === 1 ? game.trainer?.name : `${ids.length} trainers`}.`
		await game.refresh()
	}
	// Force register: the DM marks Pokémon as seen/caught for one trainer or every player.
	let forceOpen = $state(false)
	let forceName = $state("")
	let forceScope = $state<"one" | "all">("all")
	const playerIds = () => game.trainers.filter((t) => t.owner_id).map((t) => t.id)
	const dexOf = (id: string) => (id === game.trainer?.id ? dex : game.trainers.find((t) => t.id === id)?.pokedex ?? { seen: [], caught: [] }) as Dex
	async function force(level: "seen" | "caught") {
		const sp = [...(game.data?.species.values() ?? [])].find((x) => x.name.toLowerCase() === forceName.trim().toLowerCase() || x.id === forceName.trim().toLowerCase())
		if (!sp) { msg = "Pick a Pokémon from the list."; return }
		const ids = forceScope === "one" ? [game.trainer!.id] : playerIds()
		for (const id of ids) await repo.setPokedex(id, forceRegister(dexOf(id), [sp.id], level) as never)
		msg = `${sp.name} registered as ${level} for ${ids.length === 1 && forceScope === "one" ? game.trainer?.name : "every player"}.`
		forceName = ""
		await game.refresh()
	}
	async function shareAll() {
		const ids = playerIds()
		if (!confirm("Give every player everything any player has seen or caught?")) return
		const merged = mergeDexes(ids.map(dexOf))
		for (const id of ids) await repo.setPokedex(id, merged as never)
		msg = `Shared: every player now has ${merged.seen.length} seen / ${merged.caught.length} caught.`
		await game.refresh()
	}
	async function clear(scope: "one" | "all") {
		const ids = scope === "one" ? [game.trainer!.id] : game.trainers.filter((t) => t.owner_id).map((t) => t.id)
		if (!confirm(scope === "one" ? `Erase ${game.trainer?.name}'s Pokédex?` : "Erase every player's Pokédex?")) return
		for (const id of ids) await repo.setPokedex(id, { seen: [], caught: [], shiny: [] } as never)
		msg = "Pokédex cleared."
		await game.refresh()
	}
</script>

<section class="dex" aria-label="Pokédex">
	<header class="head">
		<span class="count">Seen <strong>{c.seen}</strong> · Caught <strong>{c.caught}</strong> <small>of {species.length}</small></span>
		{#if game.isDm}
			<label class="view">Viewing
				<select value={game.trainer?.id} onchange={(e) => game.selectTrainer(e.currentTarget.value)}>
					<optgroup label="Players">{#each game.trainers.filter((t) => t.owner_id) as t (t.id)}<option value={t.id}>{t.name}</option>{/each}</optgroup>
					<optgroup label="NPCs">{#each game.trainers.filter((t) => !t.owner_id) as t (t.id)}<option value={t.id}>{t.name}</option>{/each}</optgroup>
				</select>
			</label>
			<div class="dm">
				<button class="btn xs" onclick={() => registerOwnedFor("one")} title="Mark the viewed trainer's owned Pokémon as caught">✔ Register owned</button>
				<button class="btn xs" onclick={() => registerOwnedFor("all")} title="Mark owned Pokémon as caught for every player">👥 Owned: all</button>
				<button class="btn xs" aria-expanded={forceOpen} onclick={() => forceOpen = !forceOpen} title="Mark a Pokémon as seen or caught">⊕ Force register</button>
				<button class="btn xs" onclick={shareAll} title="Every player gets everything any player has seen or caught">🤝 Share all</button>
				<button class="btn xs danger" onclick={() => clear("one")} title="Erase this trainer's Pokédex">Clear</button>
				<button class="btn xs danger" onclick={() => clear("all")} title="Erase every player's Pokédex">Clear all</button>
			</div>
		{/if}
	</header>
	{#if game.isDm && forceOpen}
		<form class="force" onsubmit={(e) => e.preventDefault()}>
			<input list="dex-force-species" bind:value={forceName} placeholder="Pokémon…" aria-label="Pokémon to register" />
			<datalist id="dex-force-species">{#each species as s (s.id)}<option value={s.name}></option>{/each}</datalist>
			<select bind:value={forceScope} aria-label="For whom">
				<option value="all">All players</option>
				<option value="one">{game.trainer?.name ?? "Viewed trainer"} only</option>
			</select>
			<button type="button" class="btn xs" disabled={!forceName.trim()} onclick={() => force("seen")}>👁 Seen</button>
			<button type="button" class="btn xs gold" disabled={!forceName.trim()} onclick={() => force("caught")}>● Caught</button>
		</form>
	{/if}
	{#if msg}<p class="msg">{msg}</p>{/if}

	{#if fresh.length}
		<div class="banner" role="status">
			{#each fresh as id (id)}
				{@const s = game.species(id)}
				{#if s}<div>⊕ NEW ENTRY #{dexLabel(s)} <strong>{s.name}</strong>{shinySet.has(id) ? " ✨ Shiny!" : ""} registered</div>{/if}
			{/each}
			<button class="btn xs" onclick={acknowledge}>OK</button>
		</div>
	{/if}

	{#if field.length}
		<section class="field">
			<h3 class="px">📡 Scanner</h3>
			<ul>
				{#each field as f (f.speciesId)}
					{@const s = game.species(f.speciesId)}
					<li>
						<img class="sprite" src={spriteOf(s, f.shiny)} alt="" width="40" height="40" />
						<span class="nm">{s?.name}{f.shiny ? " ✨" : ""}</span>
						{#if fresh.includes(f.speciesId)}<span class="new px">NEW</span>{:else}<span class="ok">✔ Registered</span>{/if}
						<button class="btn xs" onclick={() => popup.open({ kind: "species", id: f.speciesId })}>View</button>
					</li>
				{/each}
			</ul>
		</section>
	{/if}

	<div class="filters">
		<input type="search" bind:value={search} placeholder="Search..." aria-label="Search Pokédex" />
		<select bind:value={statusFilter} aria-label="Show">
			<option value="all">All</option><option value="seen">Seen</option><option value="caught">Caught</option><option value="unseen">Not yet seen</option>
		</select>
	</div>
	<ul class="grid scroll">
		{#each tiles as s (s.id)}
			{@const st = statusOf(dex, s.id)}
			{@const known = st !== "unseen"}
			<li>
				<button class="tile {st}" onclick={() => popup.open({ kind: "species", id: s.id })} title={known || game.isDm ? s.name : "???"}>
					<span class="num px">{dexLabel(s)}</span>
					{#if known || game.isDm}
						<img class="sprite" class:dim={!known} src={spriteOf(s, shinySet.has(s.id))} alt="" width="96" height="96" loading="lazy" />
					{:else}
						<span class="unknown px">?</span>
					{/if}
					<span class="nm">{known ? s.name : ""}{shinySet.has(s.id) ? " ✨" : ""}</span>
					{#if known}<span class="mark">{st === "caught" ? "●" : "👁"}</span>{/if}
				</button>
			</li>
		{/each}
	</ul>
</section>

<style>
	.force { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; padding: 0 12px 8px; }
	.force input { flex: 1; min-width: 140px; min-height: 32px; }
	.force select { min-height: 32px; }
	.dex { display: flex; flex-direction: column; min-height: 0; flex: 1; padding: 10px; gap: 8px; }
	.head { display: flex; flex-wrap: wrap; gap: 6px 10px; align-items: center; }
	.count { font-size: 14px; }
	.count strong { color: var(--g-gold); }
	.count small { color: var(--g-muted); }
	.view { display: flex; align-items: center; gap: 4px; font-size: 13px; color: var(--g-muted); }
	.view select { min-height: 30px; padding: 2px 6px; }
	.dm { display: flex; flex-wrap: wrap; gap: 4px; }
	.xs { min-height: 28px; padding: 4px 8px; font-size: 7px; }
	.danger { background: var(--g-red-dark); }
	.msg { margin: 0; padding: 6px 10px; background: var(--g-panel-3); border-radius: 4px; font-size: 13px; }
	.banner { background: linear-gradient(90deg, #1f5d3f, #2b7a54); border: 2px solid var(--g-edge); border-radius: 6px; padding: 8px 10px; display: flex; flex-direction: column; gap: 4px; font-size: 13px; }
	.banner .btn { align-self: flex-end; }
	.field { background: var(--g-panel-2); border: 2px solid var(--g-edge); border-radius: 6px; padding: 6px 8px; }
	.field h3 { font-size: 8px; color: var(--g-sky); margin: 0 0 4px; }
	.field ul { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 2px; }
	.field li { display: flex; align-items: center; gap: 6px; }
	.field img { width: 40px; height: 40px; }
	.field .nm { flex: 1; }
	.new { font-size: 7px; color: #10121b; background: var(--g-gold); padding: 2px 4px; border-radius: 3px; }
	.ok { color: var(--g-mint); font-size: 12px; }
	.filters { display: flex; gap: 6px; }
	.filters input { flex: 1; min-width: 0; }
	.grid { list-style: none; margin: 0; padding: 0; display: grid; grid-template-columns: repeat(auto-fill, minmax(76px, 1fr)); gap: 6px; }
	.tile { all: unset; box-sizing: border-box; cursor: pointer; width: 100%; position: relative; display: flex; flex-direction: column; align-items: center; background: var(--g-panel-2); border: 2px solid var(--g-edge); border-radius: 4px; padding: 2px 2px 4px; min-height: 96px; }
	.tile.caught { border-color: color-mix(in srgb, var(--g-red) 60%, var(--g-edge)); }
	.tile:focus-visible { outline: 2px solid var(--g-gold); }
	.tile img { width: 64px; height: 64px; }
	.tile img.dim { filter: brightness(0) opacity(0.45); }
	.unknown { width: 64px; height: 64px; display: grid; place-items: center; font-size: 20px; color: var(--g-line); }
	.num { position: absolute; top: 3px; left: 4px; font-size: 6px; color: var(--g-muted); }
	.nm { font-size: 11px; text-align: center; line-height: 1.1; min-height: 1.1em; }
	.mark { position: absolute; top: 2px; right: 4px; font-size: 10px; color: var(--g-red); }
</style>
