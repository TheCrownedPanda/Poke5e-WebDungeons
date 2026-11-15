<script lang="ts">
	// Shared map overlay. Drag the background to pan, pinch or scroll to zoom. Tokens: the DM moves anything;
	// players move the tokens they own (their trainer and their Pokémon). Pointer events, so touch screens work.
	import { onMount } from "svelte"
	import { maps, resizeMapImage, type MapToken } from "../maps.svelte"
	import { game } from "../store.svelte"
	import { sessionState as s } from "../session.svelte"
	import { campaignDb as db } from "../supabase"
	import { spriteOf } from "../gameData"
	import { trainerIcon } from "../trainerSheet"

	let { onclose }: { onclose: () => void } = $props()

	let viewport = $state<HTMLDivElement>()
	let layer = $state<HTMLDivElement>()
	let scale = $state(1)
	let tx = $state(0)
	let ty = $state(0)
	let paletteOpen = $state(false)
	/** DM: the map gallery (opens by itself when there is no active map yet) */
	let galleryOpen = $state(false)
	$effect(() => { if (game.isDm && !maps.currentId && maps.maps.length) galleryOpen = true })
	let selectedId = $state<string | null>(null)
	let msg = $state<string | null>(null)
	let busy = $state(false)
	let fileInput = $state<HTMLInputElement>()

	let isDm = $derived(game.isDm)
	let map = $derived(maps.current)
	let myTrainerIds = $derived(game.trainers.filter((t) => t.owner_id && t.owner_id === s.profile?.user_id).map((t) => t.id))
	const canMove = (t: MapToken) => isDm || (!!t.owner_trainer && myTrainerIds.includes(t.owner_trainer))
	let selected = $derived(maps.tokens.find((t) => t.id === selectedId))

	// ---- view: fit the map when it changes
	const fit = () => {
		if (!viewport || !map) return
		const r = viewport.getBoundingClientRect()
		scale = Math.min(r.width / map.width, r.height / map.height)
		tx = (r.width - map.width * scale) / 2
		ty = (r.height - map.height * scale) / 2
	}
	$effect(() => { void map?.id; void viewport; fit() })
	onMount(() => {
		void maps.reload()
		const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onclose() }
		window.addEventListener("keydown", onKey)
		window.addEventListener("resize", fit)
		return () => { window.removeEventListener("keydown", onKey); window.removeEventListener("resize", fit) }
	})

	const zoomAt = (factor: number, cx: number, cy: number) => {
		const next = Math.min(8, Math.max(0.05, scale * factor))
		const f = next / scale
		tx = cx - (cx - tx) * f
		ty = cy - (cy - ty) * f
		scale = next
	}
	const onWheel = (e: WheelEvent) => {
		e.preventDefault()
		const r = viewport!.getBoundingClientRect()
		zoomAt(e.deltaY < 0 ? 1.15 : 1 / 1.15, e.clientX - r.left, e.clientY - r.top)
	}

	// ---- pan / pinch on the background
	// active pointers on the background (only read inside handlers, so it need not be reactive)
	// eslint-disable-next-line svelte/prefer-svelte-reactivity
	const pts = new Map<number, { x: number, y: number }>()
	let pinch: { d: number } | null = null
	const bgDown = (e: PointerEvent) => {
		viewport!.setPointerCapture(e.pointerId)
		pts.set(e.pointerId, { x: e.clientX, y: e.clientY })
		if (pts.size === 2) { const [a, b] = [...pts.values()]; pinch = { d: Math.hypot(a.x - b.x, a.y - b.y) } }
		selectedId = null
	}
	const bgMove = (e: PointerEvent) => {
		const prev = pts.get(e.pointerId)
		if (!prev) return
		pts.set(e.pointerId, { x: e.clientX, y: e.clientY })
		if (pts.size === 1) { tx += e.clientX - prev.x; ty += e.clientY - prev.y; return }
		if (pts.size === 2 && pinch) {
			const [a, b] = [...pts.values()]
			const d = Math.hypot(a.x - b.x, a.y - b.y)
			const r = viewport!.getBoundingClientRect()
			zoomAt(d / pinch.d, (a.x + b.x) / 2 - r.left, (a.y + b.y) / 2 - r.top)
			pinch = { d }
		}
	}
	const bgUp = (e: PointerEvent) => { pts.delete(e.pointerId); if (pts.size < 2) pinch = null }

	// ---- token drag
	let drag = $state<{ id: string, moved: boolean, sx: number, sy: number } | null>(null)
	const tokDown = (e: PointerEvent, t: MapToken) => {
		e.stopPropagation()
		selectedId = t.id
		if (!canMove(t)) return
		;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
		drag = { id: t.id, moved: false, sx: e.clientX, sy: e.clientY }
		maps.dragging = t.id
	}
	const tokMove = (e: PointerEvent) => {
		if (!drag || !layer) return
		if (!drag.moved && Math.hypot(e.clientX - drag.sx, e.clientY - drag.sy) < 4) return
		drag.moved = true
		const r = layer.getBoundingClientRect()
		maps.move(drag.id, (e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height)
	}
	const tokUp = async () => {
		if (!drag) return
		drag = null
		await maps.flush()
		maps.dragging = null
	}

	/** where new tokens land: the middle of what's on screen */
	const viewCentre = () => {
		if (!viewport || !map) return { x: 0.5, y: 0.5 }
		const r = viewport.getBoundingClientRect()
		const jitter = () => (Math.random() - 0.5) * 0.12
		return { x: (r.width / 2 - tx) / (map.width * scale) + jitter(), y: (r.height / 2 - ty) / (map.height * scale) + jitter() }
	}
	const say = (m: string | null) => { msg = m; if (m) setTimeout(() => { if (msg === m) msg = null }, 3500) }

	// ---- palette
	type Placeable = { key: string, kind: "trainer" | "pokemon", ref_id: string | null, owner_trainer: string | null, label: string, image: string }
	const trainerToken = (t: { id: string, name: string, sheet: unknown }): Placeable =>
		({ key: t.id, kind: "trainer", ref_id: t.id, owner_trainer: t.id, label: t.name, image: trainerIcon(t.sheet) ?? "" })
	const monToken = (p: { id: string, speciesId: string, nickname: string | null, shiny: boolean }, owner: string): Placeable => ({
		key: p.id, kind: "pokemon", ref_id: p.id, owner_trainer: owner,
		label: p.nickname || game.species(p.speciesId)?.name || p.speciesId, image: spriteOf(game.species(p.speciesId), p.shiny),
	})
	// DM: any trainer (players and NPCs) and their party
	let dmTrainerId = $state<string>("")
	let dmParty = $state<Placeable[]>([])
	$effect(() => {
		const id = dmTrainerId
		if (!isDm || !id) { dmParty = []; return }
		void db.from("campaign_pokemon").select("id, species_id, nickname, shiny").eq("trainer_id", id).eq("location", "party").order("slot")
			.then(({ data }) => { if (dmTrainerId === id) dmParty = (data ?? []).map((r) => monToken({ id: r.id, speciesId: r.species_id, nickname: r.nickname, shiny: r.shiny }, id)) })
	})
	let wildName = $state("")
	let palette = $derived.by((): Placeable[] => {
		if (isDm) {
			const t = game.trainers.find((x) => x.id === dmTrainerId)
			return t ? [trainerToken(t), ...dmParty] : []
		}
		const me = game.trainers.find((x) => x.id === game.trainer?.id)
		if (!me || !game.trainer) return []
		return [trainerToken(me), ...game.party.map((p) => monToken(p, me.id))]
	})
	const onMap = (p: Placeable) => maps.tokens.find((t) => t.ref_id === p.ref_id)
	const place = async (p: Placeable) => {
		busy = true
		const t = { kind: p.kind, ref_id: p.ref_id, owner_trainer: p.owner_trainer, label: p.label, image: p.image }
		say(await maps.place(t, viewCentre()))
		busy = false
	}
	const placeWild = async () => {
		const sp = [...(game.data?.species.values() ?? [])].find((x) => x.name.toLowerCase() === wildName.trim().toLowerCase())
		if (!sp) { say("Pick a Pokémon from the list."); return }
		busy = true
		say(await maps.place({ kind: "pokemon", ref_id: null, owner_trainer: null, label: `Wild ${sp.name}`, image: spriteOf(sp, false) }, viewCentre()))
		busy = false
		wildName = ""
	}
	const removeTok = async (id: string) => { say(await maps.removeToken(id)); if (selectedId === id) selectedId = null }

	// ---- DM: maps
	const upload = async (e: Event) => {
		const file = (e.currentTarget as HTMLInputElement).files?.[0]
		;(e.currentTarget as HTMLInputElement).value = ""
		if (!file) return
		busy = true
		try {
			const r = await resizeMapImage(file)
			say(await maps.upload(file.name.replace(/\.[^.]+$/, "").slice(0, 80) || "Map", r.image, r.width, r.height, r.thumb))
		} catch (err) { say((err as Error).message) }
		busy = false
	}
	const rename = async () => {
		if (!map) return
		const name = prompt("Map name", map.name)?.trim()
		if (name) say(await maps.rename(map.id, name.slice(0, 80)))
	}
	const del = async () => {
		if (map && confirm(`Delete the map “${map.name}” and its tokens?`)) say(await maps.remove(map.id))
	}
</script>

<div class="mapview" role="dialog" aria-modal="true" aria-label="Map">
	<header class="bar">
		<b class="px ttl">{map?.name ?? "Map"}</b>
		{#if isDm}
			{#if map && map.id === maps.currentId}<span class="chip-active px">Active · players see this</span>
			{:else if map}<span class="chip-preview px">Preview · players see {maps.active?.name ?? "nothing"}</span>
				<button class="btn mint sm" onclick={() => maps.show(map!.id)}>Make active</button>{/if}
			<button class="btn sm" aria-expanded={galleryOpen} onclick={() => galleryOpen = !galleryOpen}>Maps ({maps.maps.length})</button>
			<button class="btn sm" disabled={busy} onclick={() => fileInput?.click()}>Upload map</button>
			<input bind:this={fileInput} type="file" accept="image/*" hidden onchange={upload} />
			{#if map}<button class="btn ghost sm" onclick={rename}>Rename</button><button class="btn ghost sm" onclick={del}>Delete</button>{/if}
		{/if}
		<span class="grow"></span>
		{#if map}
			<button class="btn ghost sm" onclick={() => zoomAt(1.25, (viewport?.clientWidth ?? 0) / 2, (viewport?.clientHeight ?? 0) / 2)} aria-label="Zoom in">＋</button>
			<button class="btn ghost sm" onclick={() => zoomAt(0.8, (viewport?.clientWidth ?? 0) / 2, (viewport?.clientHeight ?? 0) / 2)} aria-label="Zoom out">－</button>
			<button class="btn ghost sm" onclick={fit}>Fit</button>
			<button class="btn gold sm" aria-expanded={paletteOpen} onclick={() => paletteOpen = !paletteOpen}>Tokens</button>
		{/if}
		<button class="btn red sm" onclick={onclose} aria-label="Close map">✕</button>
	</header>

	<div class="body">
		{#if map && maps.image}
			<div class="viewport" role="application" aria-label="Map: drag to pan, pinch or scroll to zoom" bind:this={viewport} onpointerdown={bgDown} onpointermove={bgMove} onpointerup={bgUp} onpointercancel={bgUp} onwheel={onWheel}>
				<div class="layer" bind:this={layer} style:width="{map.width}px" style:height="{map.height}px" style:transform="translate({tx}px, {ty}px) scale({scale})">
					<img class="mapimg" src={maps.image} alt={map.name} draggable="false" />
					{#each maps.tokens as t (t.id)}
						<button
							class="tok" class:mine={!isDm && canMove(t)} class:sel={selectedId === t.id} class:locked={!canMove(t)} class:pokemon={t.kind === "pokemon"}
							style:left="{t.x * 100}%" style:top="{t.y * 100}%" style:--inv={1 / scale}
							onpointerdown={(e) => tokDown(e, t)} onpointermove={tokMove} onpointerup={tokUp} onpointercancel={tokUp}
							aria-label="{t.label}{canMove(t) ? " (drag to move)" : ""}"
						>
							{#if t.image}<img src={t.image} alt="" draggable="false" />{:else}<span class="initial">{t.label.slice(0, 1)}</span>{/if}
							<span class="lbl">{t.label}</span>
						</button>
					{/each}
				</div>
			</div>
		{:else}
			<div class="empty">
				{#if isDm}<p>No active map. Open <b>Maps</b> and press <b>Make active</b> on one, or <b>Upload map</b> (any picture: a town, a route, a dungeon).</p>
				{:else}<p class="px">The DM hasn't put a map up yet.</p>{/if}
			</div>
		{/if}

		{#if galleryOpen && isDm}
			<section class="gallery panel" aria-label="Maps">
				<header><h3 class="px">Maps</h3><button class="btn ghost xs" onclick={() => galleryOpen = false} aria-label="Close maps">✕</button></header>
				<ul>
					{#each maps.maps as m (m.id)}
						<li class:active={m.id === maps.currentId} class:viewing={m.id === map?.id}>
							<button class="thumb" onclick={() => { void maps.view(m.id); galleryOpen = false }} aria-label="View {m.name}">
								{#if m.thumb}<img src={m.thumb} alt="" />{:else}<span class="px">{m.name}</span>{/if}
								{#if m.id === maps.currentId}<span class="badge px">Active</span>{/if}
							</button>
							<span class="mname">{m.name}</span>
							<span class="acts">
								<button class="btn ghost xs" onclick={() => { void maps.view(m.id); galleryOpen = false }}>View</button>
								{#if m.id === maps.currentId}<button class="btn ghost xs" onclick={() => maps.show(null)}>Hide from players</button>
								{:else}<button class="btn mint xs" onclick={() => { void maps.show(m.id); galleryOpen = false }}>Make active</button>{/if}
							</span>
						</li>
					{/each}
				</ul>
				{#if !maps.maps.length}<p class="hint">No maps yet. Upload one.</p>{/if}
				<p class="hint">View lets you look at a map without changing what players see. The active map is the one on every player's screen.</p>
			</section>
		{/if}

		{#if paletteOpen && map}
			<aside class="palette panel">
				<h3 class="px">Place on the map</h3>
				{#if isDm}
					<label>Trainer
						<select bind:value={dmTrainerId}>
							<option value="">Choose…</option>
							<optgroup label="Players">{#each game.trainers.filter((t) => t.owner_id) as t (t.id)}<option value={t.id}>{t.name}</option>{/each}</optgroup>
							<optgroup label="NPCs">{#each game.trainers.filter((t) => !t.owner_id) as t (t.id)}<option value={t.id}>{t.name}</option>{/each}</optgroup>
						</select>
					</label>
				{/if}
				<ul>
					{#each palette as p (p.key)}
						{@const tok = onMap(p)}
						<li>
							{#if p.image}<img src={p.image} alt="" />{:else}<span class="initial sm">{p.label.slice(0, 1)}</span>{/if}
							<span class="nm">{p.label}</span>
							{#if tok}<button class="btn ghost xs" onclick={() => removeTok(tok.id)}>Remove</button>
							{:else}<button class="btn mint xs" disabled={busy} onclick={() => place(p)}>Place</button>{/if}
						</li>
					{/each}
				</ul>
				{#if isDm}
					<form class="wild" onsubmit={(e) => { e.preventDefault(); placeWild() }}>
						<label>Wild Pokémon
							<input list="map-species" bind:value={wildName} placeholder="Species…" />
						</label>
						<datalist id="map-species">{#each [...(game.data?.species.values() ?? [])] as sp (sp.id)}<option value={sp.name}></option>{/each}</datalist>
						<button class="btn mint xs" disabled={busy || !wildName.trim()}>Place</button>
					</form>
					<p class="hint">Players can move their own trainer and Pokémon; everything else only you can move.</p>
				{:else}
					<p class="hint">You can move your trainer and your Pokémon. Drag the map to look around; pinch or scroll to zoom.</p>
				{/if}
			</aside>
		{/if}
	</div>

	{#if selected && canMove(selected) && !drag}
		<div class="selbar">
			<span>{selected.label}</span>
			<button class="btn ghost xs" onclick={() => removeTok(selected.id)}>Remove from map</button>
		</div>
	{/if}
	{#if msg}<p class="msg px" role="status">{msg}</p>{/if}
</div>

<style>
	.mapview { position: fixed; inset: 0; z-index: 40; display: flex; flex-direction: column; background: #0c0e16; color: var(--g-text); }
	.bar { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; padding: 8px 12px; background: linear-gradient(180deg, #232842, #181c2c); border-bottom: 2px solid var(--g-edge); }
	.ttl { font-size: 10px; margin-right: 6px; }
	.grow { flex: 1; }
	.sm { min-height: 34px; padding: 6px 10px; font-size: 8px; }
	.xs { min-height: 30px; padding: 2px 8px; font-size: 7px; }
	.body { position: relative; flex: 1; min-height: 0; display: flex; }
	.viewport { position: relative; flex: 1; overflow: hidden; touch-action: none; cursor: grab; background: repeating-conic-gradient(#141725 0 25%, #10121c 0 50%) 0 0 / 32px 32px; }
	.viewport:active { cursor: grabbing; }
	.layer { position: absolute; left: 0; top: 0; transform-origin: 0 0; }
	.mapimg { width: 100%; height: 100%; display: block; user-select: none; -webkit-user-drag: none; pointer-events: none; box-shadow: 0 0 0 2px var(--g-edge); }
	.tok {
		all: unset; position: absolute; width: 0; height: 0; touch-action: none; cursor: grab;
		display: flex; flex-direction: column; align-items: center;
	}
	.tok > img, .tok > .initial {
		position: absolute; bottom: 0; width: 64px; height: 64px; transform: translate(0, 0) scale(var(--inv)); transform-origin: 50% 100%;
		image-rendering: pixelated; filter: drop-shadow(0 3px 0 rgb(0 0 0 / 0.45)); left: -32px;
	}
	.tok > .initial { display: grid; place-items: center; border-radius: 50%; background: var(--g-panel-2); border: 3px solid var(--g-edge); font: 700 26px var(--g-ui); width: 48px; height: 48px; left: -24px; bottom: 8px; }
	.tok .lbl {
		position: absolute; top: 0; left: 0; transform: translate(-50%, 2px) scale(var(--inv)); transform-origin: 50% 0; white-space: nowrap;
		font: 12px var(--g-ui); padding: 1px 6px; border-radius: 999px; background: rgb(12 14 22 / 0.85); border: 1px solid var(--g-edge);
	}
	.tok.mine .lbl { border-color: var(--g-gold); color: var(--g-gold); }
	.tok.sel .lbl { background: var(--g-red); color: #fff; }
	.tok.locked { cursor: pointer; }
	.tok.mine { z-index: 2; }
	.tok.sel { z-index: 3; }
	.tok:focus-visible .lbl { outline: 2px solid var(--g-gold); }
	.empty { flex: 1; display: grid; place-items: center; padding: 24px; text-align: center; color: var(--g-muted); }
	.chip-active, .chip-preview { font-size: 7px; padding: 5px 8px; border-radius: 999px; border: 2px solid var(--g-edge); }
	.chip-active { background: #1c5a3a; color: #bff5d6; }
	.chip-preview { background: #5a4a1c; color: #ffe9a8; }
	.gallery { position: absolute; inset: 12px; z-index: 5; display: flex; flex-direction: column; gap: 10px; padding: 12px; overflow-y: auto; }
	.gallery header { display: flex; justify-content: space-between; align-items: center; }
	.gallery h3 { font-size: 10px; margin: 0; }
	.gallery ul { list-style: none; margin: 0; padding: 0; display: grid; grid-template-columns: repeat(auto-fill, minmax(200px, 1fr)); gap: 12px; }
	.gallery li { display: flex; flex-direction: column; gap: 6px; padding: 8px; background: var(--g-panel-2); border: 2px solid var(--g-edge); border-radius: 8px; }
	.gallery li.active { border-color: #2fbf71; box-shadow: 0 0 0 2px #2fbf71; }
	.gallery li.viewing:not(.active) { border-color: var(--g-gold); }
	.thumb { all: unset; cursor: pointer; position: relative; display: grid; place-items: center; aspect-ratio: 4 / 3; overflow: hidden; border-radius: 6px; background: #10121c; }
	.thumb img { width: 100%; height: 100%; object-fit: cover; }
	.thumb:focus-visible { outline: 2px solid var(--g-gold); }
	.badge { position: absolute; top: 6px; left: 6px; font-size: 7px; padding: 3px 6px; border-radius: 4px; background: #2fbf71; color: #062b17; }
	.mname { font-weight: 700; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
	.acts { display: flex; gap: 6px; flex-wrap: wrap; }
	.palette { width: 300px; max-width: 85vw; display: flex; flex-direction: column; gap: 8px; padding: 12px; overflow-y: auto; border-radius: 0; border-width: 0 0 0 2px; }
	.palette h3 { font-size: 9px; margin: 0; }
	.palette label { display: flex; flex-direction: column; gap: 4px; font-size: 13px; color: var(--g-muted); }
	.palette ul { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 4px; }
	.palette li { display: flex; align-items: center; gap: 8px; padding: 4px 6px; background: var(--g-panel-2); border-radius: 6px; }
	.palette li img { width: 40px; height: 40px; image-rendering: pixelated; }
	.palette .nm { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
	.initial.sm { width: 40px; height: 40px; display: grid; place-items: center; border-radius: 50%; background: var(--g-panel-3); font-weight: 700; }
	.wild { display: flex; gap: 6px; align-items: flex-end; }
	.wild label { flex: 1; }
	.hint { font-size: 12px; color: var(--g-muted); margin: 0; }
	.selbar { position: absolute; left: 50%; bottom: 16px; transform: translateX(-50%); display: flex; gap: 10px; align-items: center; padding: 8px 12px; background: var(--g-panel); border: 2px solid var(--g-edge); border-radius: 8px; }
	.msg { position: absolute; left: 50%; top: 64px; transform: translateX(-50%); margin: 0; padding: 10px 14px; background: #f4f1e8; color: #22222a; border: 3px solid #3a3f55; border-radius: 6px; font-size: 9px; }
	@media (max-width: 760px) {
		.bar { gap: 4px; padding: 6px 8px; }
		.ttl { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
		.grow { display: none; }
		.palette { position: absolute; right: 0; top: 0; bottom: 0; box-shadow: -4px 0 0 rgb(0 0 0 / 0.3); }
	}
</style>
