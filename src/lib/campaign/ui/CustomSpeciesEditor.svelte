<script lang="ts">
	// DM: create and edit this campaign's own species (Fakémon). Saved species appear everywhere official ones do:
	// give to a player, encounters and generators, level-up, evolution targets, Pokédex.
	import { game } from "../store.svelte"
	import { sessionState as s } from "../session.svelte"
	import { repo } from "../repo"
	import { friendlyError } from "../supabase"
	import { spriteOf, type SpeciesData } from "../gameData"
	import { TYPES } from "../tools/generator"
	import { dexLabel } from "../tools/pokedex"
	import {
		MOVE_LEVELS, SIZES, SR_VALUES, blankSpecies, cloneAsCustom, isCustom, newCustomId, nextCustomNumber, validateSpecies,
	} from "../tools/customSpecies"

	type Draft = Omit<SpeciesData, "id" | "number"> & { id?: string, number?: number }
	type Text = { abilities: string, hidden: string, moves: Record<string, string>, walking: number, flying: number, swimming: number, climbing: number, burrowing: number, biomes: string[] }

	const ATTRS = ["str", "dex", "con", "int", "wis", "cha"] as const
	const LEVEL_LABEL: Record<string, string> = { start: "Starting", level2: "Level 2", level6: "Level 6", level10: "Level 10", level14: "Level 14", level18: "Level 18" }

	let customs = $derived([...(game.data?.species.values() ?? [])].filter(isCustom).sort((a, b) => a.number - b.number))
	let allSpecies = $derived([...(game.data?.species.values() ?? [])].sort((a, b) => a.name.localeCompare(b.name)))
	let draft = $state<Draft | null>(null)
	let text = $state<Text | null>(null)
	let baseName = $state("")
	let problems = $state<string[]>([])
	let msg = $state<string | null>(null)
	let busy = $state(false)

	const moveName = (id: string) => game.data?.moves.get(id)?.name ?? id
	const abilityName = (id: string) => game.data?.abilities.get(id)?.name ?? id
	const toId = (map: Map<string, { name: string }> | undefined, name: string) => {
		const n = name.trim().toLowerCase()
		if (!n || !map) return null
		if (map.has(n)) return n
		return [...map.entries()].find(([, v]) => v.name.toLowerCase() === n)?.[0] ?? n.replace(/\s+/g, "-")
	}
	const list = (v: string) => v.split(",").map((x) => x.trim()).filter(Boolean)

	function open(d: Draft) {
		draft = structuredClone($state.snapshot(d)) as Draft
		const speed = (t: string) => d.speed.find((x) => x.type === t)?.value ?? 0
		text = {
			abilities: d.abilities.filter((a) => !a.hidden).map((a) => abilityName(a.id)).join(", "),
			hidden: d.abilities.filter((a) => a.hidden).map((a) => abilityName(a.id)).join(", "),
			moves: Object.fromEntries(MOVE_LEVELS.map((l) => [l, ((d.moves[l] as string[] | undefined) ?? []).map(moveName).join(", ")])),
			walking: speed("walking"), flying: speed("flying"), swimming: speed("swimming"), climbing: speed("climbing"), burrowing: speed("burrowing"),
			biomes: [...(d.habitat?.biomes ?? [])],
		}
		problems = []
		msg = null
	}

	function startFrom() {
		const base = allSpecies.find((x) => x.name.toLowerCase() === baseName.trim().toLowerCase())
		if (!base) return msg = "Pick a species from the list to copy."
		open(cloneAsCustom(base, `${base.name} (variant)`))
		baseName = ""
	}

	/** Builds the species entry from the form. */
	function assemble(): Draft {
		const d = draft!, t = text!
		const moves: Record<string, string[] | number[]> & { start: string[] } = { ...d.moves, start: [] }
		for (const l of MOVE_LEVELS) {
			const ids = list(t.moves[l]).map((m) => toId(game.data?.moves, m)).filter((x): x is string => !!x)
			if (l === "start") moves.start = ids
			else if (ids.length) moves[l] = ids
			else delete moves[l]
		}
		const abilities = [
			...list(t.abilities).map((a) => ({ id: toId(game.data?.abilities, a)!, hidden: false })),
			...list(t.hidden).map((a) => ({ id: toId(game.data?.abilities, a)!, hidden: true })),
		]
		const speed = (["walking", "flying", "swimming", "climbing", "burrowing"] as const).filter((k) => t[k] > 0).map((k) => ({ type: k, value: Number(t[k]) }))
		return {
			...d, type: d.type.filter(Boolean), sr: Number(d.sr), minLevel: Number(d.minLevel), ac: Number(d.ac), hp: Number(d.hp),
			attributes: Object.fromEntries(ATTRS.map((a) => [a, Number(d.attributes[a])])) as SpeciesData["attributes"],
			speed: speed.length ? speed : [{ type: "walking", value: 30 }], abilities, moves,
			habitat: { ...(d.habitat ?? { regions: [] }), biomes: t.biomes, regions: d.habitat?.regions ?? [] },
		}
	}

	async function save() {
		if (!draft || !text || !game.data || !s.currentId) return
		const built = assemble()
		problems = validateSpecies(built, game.data.moves)
		const badAbility = built.abilities.filter((a) => !game.data!.abilities.has(a.id)).map((a) => a.id)
		if (badAbility.length) problems.push(`Unknown abilities: ${badAbility.join(", ")}.`)
		if (problems.length) return
		const species = { ...built, id: built.id ?? newCustomId(built.name), number: built.number ?? nextCustomNumber(game.data.species.values()), custom: true } as SpeciesData
		busy = true
		try {
			await repo.saveCustomSpecies(s.currentId, species)
			await game.loadCustomSpecies(s.currentId)
			msg = `Saved ${species.name}.`
			draft = null
			text = null
		} catch (e) {
			msg = friendlyError(e)
		} finally {
			busy = false
		}
	}

	async function remove(sp: SpeciesData) {
		if (!s.currentId || !confirm(`Delete ${sp.name}? Pokémon of this species must be released first.`)) return
		try {
			await repo.deleteCustomSpecies(s.currentId, sp.id)
			await game.loadCustomSpecies(s.currentId)
			msg = `Deleted ${sp.name}.`
		} catch (e) {
			msg = friendlyError(e)
		}
	}

	/** Uploaded art is shrunk to a small PNG and stored with the species (no separate file server needed). */
	async function upload(e: Event, key: "main" | "sprite") {
		const file = (e.currentTarget as HTMLInputElement).files?.[0]
		if (!file || !draft) return
		const img = await createImageBitmap(file)
		const max = key === "sprite" ? 96 : 256
		const scale = Math.min(1, max / Math.max(img.width, img.height))
		const canvas = document.createElement("canvas")
		canvas.width = Math.round(img.width * scale)
		canvas.height = Math.round(img.height * scale)
		const g = canvas.getContext("2d")!
		g.imageSmoothingEnabled = key !== "sprite"
		g.drawImage(img, 0, 0, canvas.width, canvas.height)
		draft.media = { ...draft.media, [key]: canvas.toDataURL("image/png") }
		if (key === "main" && !draft.media.sprite) draft.media.sprite = draft.media.main
	}
</script>

<div class="cs">
	{#if !draft}
		<p class="muted">Your own species work exactly like official ones: give them to players, put them in encounter tables and generators, level them up and register them in the Pokédex. They show as C01, C02… in the Pokédex.</p>
		<div class="row">
			<button class="btn red" onclick={() => open(blankSpecies())}>＋ New species</button>
			<input list="cs-species" placeholder="…or start from a species" bind:value={baseName} />
			<datalist id="cs-species">{#each allSpecies as sp (sp.id)}<option value={sp.name}></option>{/each}</datalist>
			<button class="btn sky" onclick={startFrom} disabled={!baseName}>Copy</button>
		</div>
		{#if customs.length}
			<ul class="list">
				{#each customs as sp (sp.id)}
					<li>
						<img src={spriteOf(sp, false)} alt="" />
						<span class="px num">{dexLabel(sp)}</span>
						<span class="name">{sp.name}</span>
						<span class="muted">{sp.type.join("/")} · SR {sp.sr} · Lv {sp.minLevel}+</span>
						<button class="btn ghost" onclick={() => open(sp)}>Edit</button>
						<button class="btn ghost" onclick={() => remove(sp)}>Delete</button>
					</li>
				{/each}
			</ul>
		{:else}
			<p class="muted">No custom species yet.</p>
		{/if}
	{:else if text}
		<form onsubmit={(e) => { e.preventDefault(); void save() }}>
			<label class="wide"><span class="px">Name</span><input required bind:value={draft.name} /></label>
			<label><span class="px">Type</span>
				<select bind:value={draft.type[0]}>{#each TYPES as t (t)}<option value={t}>{t}</option>{/each}</select></label>
			<label><span class="px">Second type</span>
				<select bind:value={draft.type[1]}><option value={undefined}>—</option>{#each TYPES as t (t)}<option value={t}>{t}</option>{/each}</select></label>
			<label><span class="px">Size</span><select bind:value={draft.size}>{#each SIZES as z (z)}<option value={z}>{z}</option>{/each}</select></label>
			<label><span class="px">SR</span><select bind:value={draft.sr}>{#each SR_VALUES as v (v)}<option value={v}>{v}</option>{/each}</select></label>
			<label><span class="px">Min level</span><input type="number" min="1" max="20" bind:value={draft.minLevel} /></label>
			<label><span class="px">AC</span><input type="number" min="1" max="30" bind:value={draft.ac} /></label>
			<label><span class="px">HP (at min level)</span><input type="number" min="1" bind:value={draft.hp} /></label>
			<label><span class="px">Hit die</span><select bind:value={draft.hitDice}>{#each ["d4", "d6", "d8", "d10", "d12", "d20"] as h (h)}<option value={h}>{h}</option>{/each}</select></label>
			<div class="wide attrs">
				{#each ATTRS as a (a)}<label><span class="px">{a}</span><input type="number" min="1" max="30" bind:value={draft.attributes[a]} /></label>{/each}
			</div>
			<div class="wide attrs">
				{#each ["walking", "flying", "swimming", "climbing", "burrowing"] as const as k (k)}<label><span class="px">{k} ft</span><input type="number" min="0" step="5" bind:value={text[k]} /></label>{/each}
			</div>
			<label class="wide"><span class="px">Abilities (comma separated)</span><input list="cs-abilities" bind:value={text.abilities} /></label>
			<label class="wide"><span class="px">Hidden ability</span><input list="cs-abilities" bind:value={text.hidden} /></label>
			<datalist id="cs-abilities">{#each [...(game.data?.abilities.values() ?? [])] as ab (ab.id)}<option value={ab.name}></option>{/each}</datalist>
			{#each MOVE_LEVELS as l (l)}
				<label class="wide"><span class="px">{LEVEL_LABEL[l]} moves</span><input list="cs-moves" placeholder="Tackle, Growl" bind:value={text.moves[l]} /></label>
			{/each}
			<datalist id="cs-moves">{#each [...(game.data?.moves.values() ?? [])] as m (m.id)}<option value={m.name}></option>{/each}</datalist>
			<fieldset class="wide"><legend class="px">Habitat (none = lives anywhere)</legend>
				{#each game.data?.biomes ?? [] as b (b.id)}<label class="check"><input type="checkbox" value={b.id} bind:group={text.biomes} /> {b.name}</label>{/each}
			</fieldset>
			<label class="wide"><span class="px">Description</span><textarea rows="3" bind:value={(draft as { description?: string }).description}></textarea></label>
			<div class="wide art">
				{#if draft.media.main ?? draft.media.sprite}<img src={draft.media.main ?? draft.media.sprite} alt="" />{/if}
				<label class="btn sky file">Picture…<input type="file" accept="image/*" onchange={(e) => upload(e, "main")} /></label>
				<label class="btn sky file">Small sprite…<input type="file" accept="image/*" onchange={(e) => upload(e, "sprite")} /></label>
				{#if draft.media.main || draft.media.sprite}<button type="button" class="btn ghost" onclick={() => draft!.media = {}}>Remove art</button>{/if}
			</div>
			{#if problems.length}<ul class="problems wide">{#each problems as p (p)}<li>{p}</li>{/each}</ul>{/if}
			<div class="wide row">
				<button class="btn red" disabled={busy}>Save species</button>
				<button type="button" class="btn ghost" onclick={() => { draft = null; text = null }}>Cancel</button>
			</div>
		</form>
	{/if}
	{#if msg}<p class="note">{msg}</p>{/if}
</div>

<style>
	.cs { display: flex; flex-direction: column; gap: 10px; padding: 12px; }
	.muted { color: var(--g-muted); margin: 0; font-size: 14px; }
	.row { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
	.row input { flex: 1; min-width: 160px; }
	.list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 6px; }
	.list li { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; padding: 6px; border: 2px solid var(--g-line, #333); border-radius: 6px; }
	.list img { width: 40px; height: 40px; image-rendering: pixelated; object-fit: contain; display: grid; place-items: center; }
	.num { font-size: 8px; color: var(--g-muted); }
	.name { font-weight: bold; flex: 1; }
	form { display: grid; grid-template-columns: repeat(auto-fill, minmax(130px, 1fr)); gap: 10px; }
	label { display: flex; flex-direction: column; gap: 6px; }
	label span, legend { font-size: 7px; color: var(--g-muted); text-transform: uppercase; }
	.wide { grid-column: 1 / -1; }
	.attrs { display: grid; grid-template-columns: repeat(auto-fill, minmax(80px, 1fr)); gap: 8px; }
	fieldset { display: flex; flex-wrap: wrap; gap: 6px 12px; border: 2px solid var(--g-line, #333); border-radius: 6px; }
	.check { flex-direction: row; align-items: center; font-size: 13px; }
	.art { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
	.art img { width: 72px; height: 72px; object-fit: contain; image-rendering: pixelated; }
	.file input { display: none; }
	.problems { color: var(--g-red, #e55); margin: 0; }
	.note { margin: 0; }
</style>
