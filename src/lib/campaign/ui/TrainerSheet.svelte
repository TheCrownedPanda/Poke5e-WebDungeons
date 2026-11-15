<script lang="ts">
	// Trainer stat sheet (Poke5e 2024 trainer class): stat block, saves and skills, path features, specializations,
	// origin, feats, notes. The owner and the DM edit it; level/XP/money are changed by the DM in the console.
	import { game } from "../store.svelte"
	import { TrainerPaths } from "$lib/trainers/paths/2024"
	import { SpecializationList } from "$lib/trainers/specializations/2024/SpecializationList"
	import { ATTRIBUTES, modifier, proficiencyBonus } from "../rules"
	import { KNOWN_BADGES, readSheet, saveBonus, SKILLS, skillBonus, specializationSlots, TRAINER_HIT_DIE, type TrainerSheet } from "../trainerSheet"
	import { TRAINER_LEVELS_2024 } from "../levelup"
	import { typeColor } from "./types"
	import HpBar from "./HpBar.svelte"
	import TrainerIconPicker from "./TrainerIconPicker.svelte"
	import { trainerIcon } from "../trainerSheet"

	/** levelUp: set when the trainer may level up now (or the DM is looking); opens the guided level-up */
	let { onclose, levelUp = null }: { onclose: () => void, levelUp?: { label: string, open: () => void } | null } = $props()
	let dialog: HTMLDialogElement
	const row = game.trainerRow
	let sheet = $state<TrainerSheet>(readSheet(row?.sheet))
	let hp = $state<number>(row?.hp_current ?? readSheet(row?.sheet).hpMax)
	let editing = $state(false)
	let featText = $state("")
	let picking = $state(false)
	let msg = $state<string | null>(null)
	let badgeText = $state("")
	const addBadge = () => {
		const name = badgeText.trim()
		if (!name) return
		const known = KNOWN_BADGES.find((b) => b.name.toLowerCase() === name.toLowerCase())
		sheet.badges = [...sheet.badges, { name: known?.name ?? name, ...(known?.type ? { type: known.type } : {}), earned: new Date().toISOString().slice(0, 10) }]
		badgeText = ""
	}

	const level = game.trainer?.level ?? 1
	const prof = proficiencyBonus(level)
	const table = TRAINER_LEVELS_2024.find((r) => r.level === level)
	const gained = TRAINER_LEVELS_2024.filter((r) => r.level <= level)
	let path = $derived(TrainerPaths.find((p) => p.name === sheet.path))
	let pathFeatures = $derived(path ? ([[2, path.features.level2], [5, path.features.level5], [9, path.features.level9], [15, path.features.level15]] as const)
		.filter(([l]) => l <= level).map(([l, f]) => ({ level: l, name: "name" in f ? f.name : sheet.path, description: f.description })) : [])
	let origin = $derived(game.data?.origins.find((o) => o.id === sheet.origin))
	const sign = (n: number) => n >= 0 ? `+${n}` : `${n}`
	const specs = Object.entries(SpecializationList)

	const toggleSave = (a: typeof ATTRIBUTES[number]) => sheet.saves = sheet.saves.includes(a) ? sheet.saves.filter((x) => x !== a) : [...sheet.saves, a]
	const cycleSkill = (id: string) => {
		const next = ((sheet.skills[id] ?? 0) + 1) % 3
		const skills = { ...sheet.skills }
		if (next === 0) delete skills[id]
		else skills[id] = next as 1 | 2
		sheet.skills = skills
	}
	const toggleSpec = (type: string) => {
		if (sheet.specializations.includes(type)) sheet.specializations = sheet.specializations.filter((x) => x !== type)
		else if (sheet.specializations.length < specializationSlots(level)) sheet.specializations = [...sheet.specializations, type]
	}
	const save = async () => {
		msg = await game.saveTrainerSheet($state.snapshot(sheet), Math.max(0, Math.min(hp, sheet.hpMax)))
		if (!msg) { editing = false; msg = "Saved." }
	}
	$effect(() => { dialog?.showModal() })
</script>

<dialog bind:this={dialog} class="ts" onclose={onclose} aria-label="Trainer sheet">
	<header>
		<button class="icon" disabled={!editing} onclick={() => picking = !picking} title={editing ? "Choose a trainer icon" : ""}>
			{#if trainerIcon(sheet)}<img src={trainerIcon(sheet)} alt="" width="80" height="80" />{:else}<span class="px">?</span>{/if}
		</button>
		<div>
			<h2 class="px">{game.trainer?.name}</h2>
			<p class="sub">Trainer Lv {level} · {sheet.path || "No path yet"}{origin ? ` · ${origin.name}` : ""}</p>
		</div>
		{#if levelUp && !editing}<button class="btn gold sm lvbtn" onclick={() => { dialog.close(); levelUp!.open() }}>{levelUp.label}</button>{/if}
		{#if !editing}<button class="btn sm" onclick={() => editing = true}>Edit</button>{/if}
		<button class="btn ghost sm" onclick={() => dialog.close()} aria-label="Close">✕</button>
	</header>

	<div class="body scroll">
		{#if editing && picking}
			<section class="pick">
				<h3 class="px">Trainer icon</h3>
				<TrainerIconPicker value={sheet.avatar} onpick={(id) => { sheet.avatar = id; picking = false }} />
			</section>
		{:else if editing}
			<button class="btn sky sm" onclick={() => picking = true}>🧑 Choose trainer icon</button>
		{/if}
		<div class="row4">
			<div class="box"><span class="px">Prof</span><b>+{prof}</b></div>
			<div class="box"><span class="px">AC</span>{#if editing}<input type="number" bind:value={sheet.ac} />{:else}<b>{sheet.ac}</b>{/if}</div>
			<div class="box"><span class="px">Init</span><b>{sign(modifier(sheet.attributes.dex))}</b></div>
			<div class="box"><span class="px">Speed</span>{#if editing}<input type="number" bind:value={sheet.speed} />{:else}<b>{sheet.speed}ft</b>{/if}</div>
		</div>
		<div class="hp">
			<span class="px">HP</span>
			{#if editing}
				<input type="number" bind:value={hp} aria-label="Current HP" /> / <input type="number" bind:value={sheet.hpMax} aria-label="Max HP" />
				<small>Hit die {TRAINER_HIT_DIE}</small>
			{:else}
				<div class="bar"><HpBar current={hp} max={sheet.hpMax} /></div><small>{TRAINER_HIT_DIE}</small>
			{/if}
		</div>
		<div class="row4 small">
			<div class="box"><span class="px">Pokéslots</span><b>{table?.pokeslots ?? 3}</b></div>
			<div class="box"><span class="px">Max SR</span><b>{table?.maxSr ?? 2}</b></div>
			<div class="box"><span class="px">Passive Perc.</span><b>{10 + skillBonus(sheet, level, "perception")}</b></div>
			<div class="box"><span class="px">Money</span><b>₽{game.trainer?.money.toLocaleString()}</b></div>
		</div>

		<div class="attrs">
			{#each ATTRIBUTES as a (a)}
				<div class="attr">
					<span class="px">{a}</span>
					{#if editing}<input type="number" min="1" max="30" bind:value={sheet.attributes[a]} />{:else}<b>{sheet.attributes[a]}</b>{/if}
					<small>{sign(modifier(sheet.attributes[a]))}</small>
					<button class="save" class:on={sheet.saves.includes(a)} disabled={!editing} onclick={() => toggleSave(a)} title="Saving throw proficiency">Save {sign(saveBonus(sheet, level, a))}</button>
				</div>
			{/each}
		</div>

		<h3 class="px">Skills <small>{editing ? "tap: none → proficient → expert" : ""}</small></h3>
		<ul class="skills">
			{#each SKILLS as sk (sk.id)}
				<li><button class="rank r{sheet.skills[sk.id] ?? 0}" disabled={!editing} onclick={() => cycleSkill(sk.id)} aria-label="{sk.name} proficiency"></button><span>{sk.name} <small>({sk.attr.toUpperCase()})</small></span><b>{sign(skillBonus(sheet, level, sk.id))}</b></li>
			{/each}
		</ul>

		<h3 class="px">Trainer path</h3>
		{#if editing}
			<select bind:value={sheet.path}><option value="">— none —</option>{#each TrainerPaths as p (p.name)}<option value={p.name}>{p.name}</option>{/each}</select>
		{/if}
		{#each pathFeatures as f (f.level)}
			<div class="feat"><b>{f.name} <small class="px">Lv{f.level}</small></b>{#each f.description as d, i (i)}<p>{d}</p>{/each}</div>
		{:else}{#if !editing}<p class="muted">Chosen at level 2.</p>{/if}{/each}

		<h3 class="px">Specializations <small>{sheet.specializations.length}/{specializationSlots(level)}</small></h3>
		<div class="specs">
			{#each specs as [type, sp] (type)}
				{#if editing || sheet.specializations.includes(type)}
					<button class="spec" class:on={sheet.specializations.includes(type)} disabled={!editing} style:--type={typeColor(type)} onclick={() => toggleSpec(type)}>{sp.name}</button>
				{/if}
			{/each}
		</div>

		<h3 class="px">Origin</h3>
		{#if editing}
			<select bind:value={sheet.origin}><option value="">— none —</option>{#each game.data?.origins ?? [] as o (o.id)}<option value={o.id}>{o.name}</option>{/each}</select>
		{:else if origin}
			<p class="muted">{origin.description}</p>
		{/if}

		<h3 class="px">Background & feats</h3>
		{#if editing}
			<input bind:value={sheet.background} placeholder="Background" />
			<div class="featadd"><input bind:value={featText} placeholder="Add a feat" /><button class="btn sm" onclick={() => { if (featText.trim()) { sheet.feats = [...sheet.feats, featText.trim()]; featText = "" } }}>Add</button></div>
		{:else if sheet.background}<p>{sheet.background}</p>{/if}
		<div class="specs">{#each sheet.feats as f, i (i)}<span class="chip featchip">{f}{#if editing}<button class="x" onclick={() => sheet.feats = sheet.feats.filter((_v, j) => j !== i)} aria-label="Remove">✕</button>{/if}</span>{/each}</div>

		<h3 class="px">Badges <small>{sheet.badges.length}</small></h3>
		{#if sheet.badges.length}
			<div class="badges">
				{#each sheet.badges as b, i (i)}
					<span class="badge" title={b.earned ? `Earned ${b.earned}` : ""}>
						<span class="gem" style:background={b.type ? typeColor(b.type) : "var(--g-gold)"}></span>{b.name}
						{#if editing && game.isDm}<button class="x" onclick={() => sheet.badges = sheet.badges.filter((_v, j) => j !== i)} aria-label="Remove badge">✕</button>{/if}
					</span>
				{/each}
			</div>
		{:else}<p class="muted">No badges yet.</p>{/if}
		{#if editing && game.isDm}
			<div class="featadd"><input list="ts-badges" bind:value={badgeText} placeholder="Award a badge" /><button class="btn sm" onclick={addBadge}>Award</button></div>
			<datalist id="ts-badges">{#each KNOWN_BADGES as b (b.name)}<option value={b.name}></option>{/each}</datalist>
		{:else if editing}<p class="muted">Badges are awarded by the DM.</p>{/if}

		<h3 class="px">Class features gained</h3>
		<p class="muted">{gained.flatMap((r) => r.features).join(" · ")}</p>

		<h3 class="px">About</h3>
		{#if editing}
			<div class="two"><input bind:value={sheet.gender} placeholder="Gender" /><input bind:value={sheet.age} placeholder="Age" /></div>
			<textarea bind:value={sheet.description} rows="3" placeholder="Appearance, personality…"></textarea>
			<textarea bind:value={sheet.notes} rows="3" placeholder="Notes"></textarea>
		{:else}
			{#if sheet.gender || sheet.age}<p>{[sheet.gender, sheet.age && `Age ${sheet.age}`].filter(Boolean).join(" · ")}</p>{/if}
			{#if sheet.description}<p>{sheet.description}</p>{/if}
			{#if sheet.notes}<p class="muted">{sheet.notes}</p>{/if}
		{/if}
		{#if msg}<p class="note">{msg}</p>{/if}
	</div>

	{#if editing}
		<footer><button class="btn ghost" onclick={() => { sheet = readSheet(row?.sheet); editing = false }}>Cancel</button><button class="btn mint" onclick={save}>Save sheet</button></footer>
	{/if}
</dialog>

<style>
	.lvbtn { animation: lvpulse 1s steps(2) infinite; }
	@keyframes lvpulse { 50% { filter: brightness(1.3); } }
	@media (prefers-reduced-motion: reduce) { .lvbtn { animation: none; } }
	.ts { width: min(640px, calc(100vw - 24px)); max-height: calc(100dvh - 24px); padding: 0; color: var(--g-text); background: var(--g-panel); border: 2px solid var(--g-edge); box-shadow: 0 0 0 2px var(--g-line), 0 12px 40px rgb(0 0 0 / 0.6); border-radius: 8px; flex-direction: column; }
	.ts[open] { display: flex; }
	.ts::backdrop { background: rgb(5 6 12 / 0.7); }
	header { display: flex; align-items: center; gap: 8px; padding: 12px; border-bottom: 2px solid var(--g-edge); background: linear-gradient(135deg, #2b2246, var(--g-panel-2)); }
	header > div { flex: 1; }
	.icon { all: unset; width: 72px; height: 72px; flex: none; display: grid; place-items: center; border-radius: 50%; background: radial-gradient(circle, rgb(255 255 255 / 0.15), transparent 70%); border: 2px solid var(--g-line); overflow: hidden; }
	.icon:not(:disabled) { cursor: pointer; border-color: var(--g-sky); }
	.icon img { width: 100%; height: auto; image-rendering: pixelated; }
	.icon span { font-size: 18px; color: var(--g-muted); }
	.pick { display: flex; flex-direction: column; gap: 6px; }
	h2 { font-size: 13px; margin: 0; }
	.sub { margin: 6px 0 0; color: var(--g-muted); font-size: 14px; }
	.sm { min-height: 34px; padding: 6px 10px; font-size: 8px; }
	.body { padding: 12px; overflow-y: auto; display: flex; flex-direction: column; gap: 10px; }
	.row4 { display: grid; grid-template-columns: repeat(4, 1fr); gap: 6px; }
	.box, .attr { display: flex; flex-direction: column; align-items: center; gap: 2px; padding: 6px 4px; background: var(--g-panel-2); border: 2px solid var(--g-edge); border-radius: 4px; }
	.box span, .attr span { font-size: 7px; color: var(--g-muted); text-transform: uppercase; text-align: center; }
	.box b { font-size: 18px; }
	.small .box b { font-size: 15px; }
	.box input, .attr input { width: 60px; min-height: 30px; padding: 2px 6px; text-align: center; }
	.hp { display: flex; align-items: center; gap: 8px; }
	.hp > span { font-size: 8px; color: var(--g-gold); }
	.hp input { width: 70px; min-height: 30px; }
	.hp .bar { flex: 1; }
	.hp small { color: var(--g-muted); }
	.attrs { display: grid; grid-template-columns: repeat(6, 1fr); gap: 6px; }
	@media (max-width: 520px) { .attrs { grid-template-columns: repeat(3, 1fr); } .row4 { grid-template-columns: repeat(2, 1fr); } }
	.attr b { font-size: 18px; }
	.attr small { color: var(--g-mint); }
	.badges { display: flex; flex-wrap: wrap; gap: 6px; }
	.badge { display: inline-flex; align-items: center; gap: 6px; padding: 3px 8px; border: 1px solid var(--g-line); border-radius: 999px; font-size: 13px; }
	.gem { width: 12px; height: 12px; transform: rotate(45deg); border: 1px solid rgb(255 255 255 / 0.5); box-shadow: inset 0 0 0 2px rgb(0 0 0 / 0.15); }
	.save { all: unset; cursor: pointer; font-size: 11px; padding: 2px 6px; border-radius: 3px; color: var(--g-muted); border: 1px solid var(--g-line); }
	.save.on { background: var(--g-sky); color: #06223a; border-color: transparent; }
	.save:disabled { cursor: default; }
	h3 { font-size: 9px; color: var(--g-muted); text-transform: uppercase; margin: 8px 0 0; }
	h3 small { text-transform: none; font-family: var(--g-ui); }
	.skills { list-style: none; margin: 0; padding: 0; display: grid; grid-template-columns: 1fr 1fr; gap: 2px 14px; }
	@media (max-width: 520px) { .skills { grid-template-columns: 1fr; } }
	.skills li { display: flex; align-items: center; gap: 8px; padding: 3px 0; border-bottom: 1px solid var(--g-line); }
	.skills li span { flex: 1; }
	.skills small { color: var(--g-muted); }
	.rank { all: unset; cursor: pointer; width: 14px; height: 14px; border-radius: 50%; border: 2px solid var(--g-line); }
	.rank.r1 { background: var(--g-sky); border-color: var(--g-sky); }
	.rank.r2 { background: var(--g-gold); border-color: var(--g-gold); box-shadow: 0 0 0 2px var(--g-panel), 0 0 0 4px var(--g-gold); }
	.rank:disabled { cursor: default; }
	.feat { background: var(--g-panel-2); border-left: 4px solid var(--g-gold); padding: 8px 10px; border-radius: 4px; }
	.feat p { margin: 4px 0 0; font-size: 14px; color: var(--g-muted); }
	.feat small { color: var(--g-gold); font-size: 7px; }
	.specs { display: flex; flex-wrap: wrap; gap: 6px; }
	.spec { all: unset; cursor: pointer; padding: 6px 10px; border-radius: 4px; background: color-mix(in srgb, var(--type) 25%, var(--g-panel-2)); border: 2px solid transparent; font-size: 14px; }
	.spec.on { border-color: var(--type); background: color-mix(in srgb, var(--type) 60%, var(--g-panel-2)); }
	.spec:disabled { cursor: default; }
	.featchip { background: var(--g-panel-3); font-family: var(--g-ui); font-size: 13px; text-transform: none; display: inline-flex; gap: 6px; align-items: center; }
	.x { all: unset; cursor: pointer; }
	.featadd, .two { display: flex; gap: 6px; }
	.featadd input, .two input { flex: 1; }
	textarea { font: inherit; color: var(--g-text); background: var(--g-bg); border: 2px solid var(--g-line); border-radius: 4px; padding: 8px; }
	.muted { color: var(--g-muted); margin: 0; font-size: 14px; }
	p { margin: 0; }
	.note { padding: 6px 10px; background: var(--g-panel-3); border-radius: 4px; }
	footer { display: flex; gap: 8px; padding: 12px; border-top: 2px solid var(--g-edge); }
	footer .btn { flex: 1; }
</style>
