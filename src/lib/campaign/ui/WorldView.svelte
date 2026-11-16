<script lang="ts">
	// Overworld: full-screen view of the DM's active region (the overview) or, once inside, the generated map of the
	// town / route you're in. Players walk their trainer (arrow keys / WASD, or the on-screen pad), see everyone else on
	// the same map live, walk off a map's edge into the next town / route, and can run into wild Pokémon in tall grass,
	// caves and swamp. The DM sees everyone, can look at any map, and pan around freely.
	import { onMount } from "svelte"
	import { game } from "../store.svelte"
	import { world, type Facing } from "../world.svelte"
	import { drawRegion } from "../region/render"
	import { tileAt, TILE_NAMES, zoneAt, type Region } from "../region/region"
	import type { AreaMap } from "../region/area"
	import { trainerIcon } from "../trainerSheet"

	let { onclose }: { onclose: () => void } = $props()

	const TS = 16 // px per tile in the cached map image
	let zoom = $state(typeof window !== "undefined" && window.innerWidth < 760 ? 2 : 3)
	let canvas = $state<HTMLCanvasElement>()
	let box = $state<HTMLDivElement>()
	/** cached pictures of each map (region + areas), rebuilt when the map changes */
	// eslint-disable-next-line svelte/prefer-svelte-reactivity
	const pictures = new Map<string, { of: unknown, canvas: HTMLCanvasElement }>()
	// plain caches used only while drawing (not shown state)
	// eslint-disable-next-line svelte/prefer-svelte-reactivity
	const sprites = new Map<string, HTMLImageElement>()
	/** drawn (animated) positions per trainer */
	// eslint-disable-next-line svelte/prefer-svelte-reactivity
	const drawn = new Map<string, { x: number, y: number }>()
	// DM camera (players' camera follows them)
	let cam = $state<{ x: number, y: number } | null>(null)
	let dragging: { x: number, y: number, cx: number, cy: number } | null = null

	let isDm = $derived(game.isDm)
	/** the DM has no position of their own here */
	let me = $derived(isDm ? null : world.me)
	/** the DM picks which map to look at ("region" or a town / route id) */
	let dmView = $state("region")
	/** the map on screen: the player's own (region or the area they're in), or the DM's pick */
	let viewKey = $derived(isDm ? (dmView === "region" || world.areas[dmView] ? dmView : "region") : me?.area_id && world.areas[me.area_id] ? me.area_id : "region")
	let area = $derived<AreaMap | null>(viewKey === "region" ? null : world.areas[viewKey] ?? null)
	let here = $derived(world.region && me && !area ? zoneAt(world.region, me.x, me.y) : null)
	let hereTile = $derived(area && me ? area.tiles[(me.ay ?? 0) * area.width + (me.ax ?? 0)] as keyof typeof TILE_NAMES : world.region && me ? tileAt(world.region, me.x, me.y) : null)
	/** on a route on the region map with a map to explore */
	let canExplore = $derived(!isDm && !area && here?.kind === "route" && !!world.areas[here.route.id])
	let areaRoute = $derived(area ? world.region?.routes.find((r) => r.id === area.zoneId) ?? null : null)
	let viewLabels = $derived(world.region ? [{ id: "region", label: `🗺 ${world.region.name} (region map)` }, ...Object.values(world.areas).sort((a, b) => a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name, undefined, { numeric: true })).map((a) => ({ id: a.zoneId, label: `${a.kind === "town" ? "🏘" : "🌿"} ${a.name}` }))] : [])

	onMount(() => {
		// fresh positions when opened (and put the player on the map)
		void world.reload().then(async () => {
			if (isDm || !world.regionId || !game.trainer) return
			await world.enter()
			// standing in a town on the region map: start inside its map, like a game
			const p = world.me, r = world.region
			const z = p && r && !p.area_id ? zoneAt(r, p.x, p.y) : null
			if (z?.kind === "town" && world.areas[z.town.id]) world.enterArea(z.town.id)
		})
		let frame = requestAnimationFrame(function loop() { draw(); frame = requestAnimationFrame(loop) })
		const onResize = () => sizeCanvas()
		window.addEventListener("resize", onResize)
		sizeCanvas()
		return () => { cancelAnimationFrame(frame); window.removeEventListener("resize", onResize); stopWalk() }
	})

	function sizeCanvas() {
		if (!canvas || !box) return
		const dpr = window.devicePixelRatio || 1
		canvas.width = Math.round(box.clientWidth * dpr)
		canvas.height = Math.round(box.clientHeight * dpr)
	}

	const nameOf = (trainerId: string) => world.positions.find((p) => p.trainer_id === trainerId)?.name || game.trainers.find((t) => t.id === trainerId)?.name || "Trainer"
	function spriteOf(trainerId: string): HTMLImageElement | null {
		const pos = world.positions.find((p) => p.trainer_id === trainerId)
		const row = game.trainers.find((t) => t.id === trainerId)
		const src = pos?.avatar ? trainerIcon({ avatar: pos.avatar }) : row ? trainerIcon(row.sheet) : null
		if (!src) return null
		let img = sprites.get(src)
		if (!img) { img = new Image(); img.src = src; sprites.set(src, img) }
		return img.complete && img.naturalWidth ? img : null
	}

	/** a drawable map: the region itself, or an area as a region-shaped grid */
	const mapFor = (key: string): Region | null => {
		const r = world.region
		if (!r) return null
		if (key === "region") return r
		const a = world.areas[key]
		return a ? { name: a.name, seed: r.seed, size: r.size, width: a.width, height: a.height, tiles: a.tiles, towns: [], routes: [] } : null
	}
	/** where a trainer stands on the map being shown (null = on another map) */
	const spotOn = (p: { area_id?: string | null, x: number, y: number, ax?: number, ay?: number }, key: string) =>
		key === "region" ? (p.area_id ? null : { x: p.x, y: p.y }) : p.area_id === key ? { x: p.ax ?? 0, y: p.ay ?? 0 } : null

	function draw() {
		const key = viewKey, c = canvas
		const r = mapFor(key)
		if (!r || !c) return
		const src = key === "region" ? world.region : world.areas[key]
		let pic = pictures.get(key)
		if (!pic || pic.of !== src) { const cv = document.createElement("canvas"); drawRegion(cv, r, TS); pic = { of: src, canvas: cv }; pictures.set(key, pic) }
		const off = pic.canvas
		const g = c.getContext("2d")!
		const dpr = window.devicePixelRatio || 1
		const t = TS * zoom * dpr / (TS) // screen px per map px
		const tile = TS * t
		// who's on this map, animated towards their tile (a jump of more than a few tiles = a new map: no slide)
		const here = world.positions.flatMap((p) => { const at = spotOn(p, key); return at ? [{ p, at }] : [] })
		for (const { p, at } of here) {
			const id = `${key}:${p.trainer_id}`
			const d = drawn.get(id)
			if (!d || Math.abs(d.x - at.x) + Math.abs(d.y - at.y) > 3) drawn.set(id, { ...at })
			else { d.x += (at.x - d.x) * 0.35; d.y += (at.y - d.y) * 0.35; if (Math.abs(d.x - at.x) < 0.02) d.x = at.x; if (Math.abs(d.y - at.y) < 0.02) d.y = at.y }
		}
		// camera: centre on me (players) or the DM's pan position
		const mine = me ? here.find((h) => h.p.trainer_id === me!.trainer_id) : undefined
		const home = key === "region" && world.region?.towns[0] ? { x: world.region.towns[0].x + world.region.towns[0].w / 2, y: world.region.towns[0].y + world.region.towns[0].h / 2 } : { x: r.width / 2, y: r.height / 2 }
		const focus = !isDm && mine ? drawn.get(`${key}:${mine.p.trainer_id}`) ?? mine.at : cam ?? home
		const ox = Math.round(c.width / 2 - (focus.x + 0.5) * tile), oy = Math.round(c.height / 2 - (focus.y + 0.5) * tile)
		g.imageSmoothingEnabled = false
		g.fillStyle = "#0c0e16"; g.fillRect(0, 0, c.width, c.height)
		g.drawImage(off, ox, oy, r.width * tile, r.height * tile)
		// trainers: others first, me on top
		const order = [...here].sort((a, b) => (a.p.trainer_id === me?.trainer_id ? 1 : 0) - (b.p.trainer_id === me?.trainer_id ? 1 : 0) || a.at.y - b.at.y)
		g.font = `${Math.round(10 * dpr)}px system-ui, sans-serif`; g.textAlign = "center"
		for (const { p, at } of order) {
			const d = drawn.get(`${key}:${p.trainer_id}`) ?? at
			const cx = ox + (d.x + 0.5) * tile, by = oy + (d.y + 1) * tile
			const img = spriteOf(p.trainer_id)
			const mine = p.trainer_id === me?.trainer_id
			g.fillStyle = "rgba(0,0,0,0.28)"; g.beginPath(); g.ellipse(cx, by - tile * 0.12, tile * 0.42, tile * 0.16, 0, 0, Math.PI * 2); g.fill()
			if (img) {
				const h = tile * 1.7, w = h * (img.naturalWidth / img.naturalHeight)
				if (p.facing === "left") { g.save(); g.translate(cx, 0); g.scale(-1, 1); g.drawImage(img, -w / 2, by - h, w, h); g.restore() }
				else g.drawImage(img, cx - w / 2, by - h, w, h)
			} else {
				// plain marker: a round token with a facing notch
				g.fillStyle = mine ? "#e04848" : "#3d7cc8"; g.strokeStyle = "#fff"; g.lineWidth = 2 * dpr
				g.beginPath(); g.arc(cx, by - tile * 0.55, tile * 0.38, 0, Math.PI * 2); g.fill(); g.stroke()
				const [fx, fy] = ({ up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0] } as Record<Facing, [number, number]>)[p.facing]
				g.fillStyle = "#fff"; g.beginPath(); g.arc(cx + fx * tile * 0.22, by - tile * 0.55 + fy * tile * 0.22, tile * 0.09, 0, Math.PI * 2); g.fill()
			}
			if (!mine || isDm) {
				const label = nameOf(p.trainer_id) ?? ""
				const lw = g.measureText(label).width + 8 * dpr
				g.fillStyle = "rgba(20,24,38,0.85)"; g.fillRect(cx - lw / 2, by - tile * 1.95 - 12 * dpr, lw, 14 * dpr)
				g.fillStyle = "#fff"; g.fillText(label, cx, by - tile * 1.95 - 1.5 * dpr)
			}
		}
	}

	// ---- walking: one step per tap, or keep walking while held
	let walkTimer: ReturnType<typeof setInterval> | undefined
	let walkDir: [number, number] | null = null
	function startWalk(dx: number, dy: number) {
		if (isDm || !me) return
		if (walkDir && walkDir[0] === dx && walkDir[1] === dy) return
		stopWalk()
		walkDir = [dx, dy]
		world.step(dx, dy)
		walkTimer = setInterval(() => { if (walkDir) world.step(walkDir[0], walkDir[1]) }, 150)
	}
	function stopWalk() { clearInterval(walkTimer); walkTimer = undefined; walkDir = null }
	const KEYS: Record<string, [number, number]> = {
		ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0], w: [0, -1], s: [0, 1], a: [-1, 0], d: [1, 0],
	}
	function onKeyDown(ev: KeyboardEvent) {
		if (ev.target instanceof HTMLInputElement || ev.target instanceof HTMLSelectElement) return
		if (ev.key === "Escape") { onclose(); return }
		const dir = KEYS[ev.key.length === 1 ? ev.key.toLowerCase() : ev.key]
		if (!dir) return
		ev.preventDefault()
		startWalk(dir[0], dir[1])
	}
	function onKeyUp(ev: KeyboardEvent) {
		const dir = KEYS[ev.key.length === 1 ? ev.key.toLowerCase() : ev.key]
		if (dir && walkDir && dir[0] === walkDir[0] && dir[1] === walkDir[1]) stopWalk()
	}

	// ---- DM: drag to look around
	function onDown(ev: PointerEvent) {
		const r = mapFor(viewKey)
		if (!isDm || !r) return
		const h = viewKey === "region" ? r.towns[0] : null
		const c = cam ?? (h ? { x: h.x + h.w / 2, y: h.y + h.h / 2 } : { x: r.width / 2, y: r.height / 2 })
		dragging = { x: ev.clientX, y: ev.clientY, cx: c.x, cy: c.y }
		canvas?.setPointerCapture(ev.pointerId)
	}
	function onMove(ev: PointerEvent) {
		if (!dragging) return
		const tile = TS * zoom
		cam = { x: dragging.cx - (ev.clientX - dragging.x) / tile, y: dragging.cy - (ev.clientY - dragging.y) / tile }
	}
	const onUp = () => { dragging = null }
	const lookAt = (trainerId: string) => {
		const p = world.positions.find((x) => x.trainer_id === trainerId)
		if (!p) return
		dmView = p.area_id && world.areas[p.area_id] ? p.area_id : "region"
		cam = p.area_id ? { x: p.ax ?? 0, y: p.ay ?? 0 } : { x: p.x, y: p.y }
	}
	const whereIs = (p: { area_id?: string | null }) => p.area_id ? world.areas[p.area_id]?.name ?? "?" : "region map"

	const biomeName = (id: string) => game.data?.biomes.find((b) => b.id === id)?.name ?? id
	$effect(() => { void zoom; sizeCanvas() })
</script>

<svelte:window onkeydown={onKeyDown} onkeyup={onKeyUp} onblur={stopWalk} />

<div class="world" role="dialog" aria-label="World map">
	<header class="bar">
		<b class="px title">{area ? area.name : world.region?.name ?? "World"}</b>
		{#if area && areaRoute}
			<span class="where">{biomeName(areaRoute.biome)} · Lv {areaRoute.minLevel}–{areaRoute.maxLevel}{hereTile && hereTile !== "P" ? ` · ${TILE_NAMES[hereTile]}` : ""}</span>
		{:else if here}
			<span class="where">{here.kind === "town" ? here.town.name : `${here.route.name} · ${biomeName(here.route.biome)} · Lv ${here.route.minLevel}–${here.route.maxLevel}`}{hereTile && hereTile !== "R" && hereTile !== "P" ? ` · ${TILE_NAMES[hereTile]}` : ""}</span>
		{/if}
		{#if canExplore && here?.kind === "route"}<button class="btn gold sm" onclick={() => world.enterArea(here.route.id)}>Explore {here.route.name} ▶</button>{/if}
		{#if !isDm && area}<button class="btn ghost sm" onclick={() => world.leaveArea()}>🗺 Region map</button>{/if}
		{#if isDm && viewLabels.length > 1}
			<select class="viewpick" bind:value={dmView} onchange={() => cam = null} aria-label="Map to look at">
				{#each viewLabels as v (v.id)}<option value={v.id}>{v.label}</option>{/each}
			</select>
		{/if}
		<label class="zoom">Zoom <select bind:value={zoom}><option value={1}>1×</option><option value={2}>2×</option><option value={3}>3×</option><option value={4}>4×</option></select></label>
		<button class="btn ghost sm" onclick={onclose} aria-label="Close the world map">✕</button>
	</header>
	{#if world.note || world.error}<p class="note" class:err={!!world.error} role="status">{world.error ?? world.note}</p>{/if}

	<div class="stage" bind:this={box}>
		{#if !world.region}
			<p class="empty">{isDm ? "No region is open. Console → World: open a saved region for players." : "Your DM hasn't opened a region yet."}</p>
		{:else}
			<canvas bind:this={canvas} onpointerdown={onDown} onpointermove={onMove} onpointerup={onUp} onpointercancel={onUp} aria-label="Region"></canvas>
		{/if}
	</div>

	{#if world.region && !isDm}
		<div class="pad" aria-label="Walk">
			{#each [["up", 0, -1, "▲"], ["left", -1, 0, "◀"], ["right", 1, 0, "▶"], ["down", 0, 1, "▼"]] as const as [id, dx, dy, label] (id)}
				<button class="dir {id}" aria-label="Walk {id}" onpointerdown={(ev) => { ev.preventDefault(); startWalk(dx, dy) }} onpointerup={stopWalk} onpointerleave={stopWalk} onpointercancel={stopWalk}>{label}</button>
			{/each}
		</div>
	{/if}
	{#if isDm && world.positions.length}
		<div class="who">
			{#each world.positions as p (p.trainer_id)}<button class="btn ghost xs" onclick={() => lookAt(p.trainer_id)}>📍 {nameOf(p.trainer_id)} <small>({whereIs(p)})</small></button>{/each}
		</div>
	{/if}
</div>

<style>
	.world { position: fixed; inset: 0; z-index: 40; display: flex; flex-direction: column; background: #0c0e16; color: var(--g-text); }
	.bar { display: flex; align-items: center; gap: 10px; padding: 8px 12px; background: #181c2c; border-bottom: 2px solid var(--g-edge); flex-wrap: wrap; }
	.title { font-size: 11px; }
	.where { font-size: 13px; color: var(--g-gold); }
	.viewpick { max-width: 260px; }
	.zoom { margin-left: auto; display: flex; gap: 6px; align-items: center; font-size: 13px; }
	.note { margin: 0; padding: 6px 12px; background: #f4f1e8; color: #22222a; font-size: 14px; }
	.note.err { background: #5a1f1f; color: #ffd7d7; }
	.stage { flex: 1; min-height: 0; position: relative; }
	canvas { position: absolute; inset: 0; width: 100%; height: 100%; image-rendering: pixelated; touch-action: none; }
	.empty { margin: auto; padding: 40px 16px; text-align: center; color: var(--g-muted); }
	.pad { position: fixed; right: 16px; bottom: calc(16px + env(safe-area-inset-bottom)); display: grid; grid-template: "a up b" 52px "left c right" 52px "d down e" 52px / 52px 52px 52px; gap: 4px; z-index: 41; }
	.dir { border-radius: 10px; border: 2px solid var(--g-edge); background: rgb(24 28 44 / 0.85); color: #fff; font-size: 18px; touch-action: none; user-select: none; -webkit-user-select: none; cursor: pointer; }
	.dir:active { background: var(--g-red); }
	.up { grid-area: up; } .down { grid-area: down; } .left { grid-area: left; } .right { grid-area: right; }
	.who { position: fixed; left: 12px; bottom: 12px; display: flex; gap: 6px; flex-wrap: wrap; z-index: 41; }
	@media (pointer: fine) { .pad { opacity: 0.75; } }
</style>
