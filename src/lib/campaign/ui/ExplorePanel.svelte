<script lang="ts">
	// Explore: the encounter panel's "random area exploring" adventure. Your trainer (and friends who join) stand at a
	// fork; pick left / straight on / right and find wild Pokémon, trainers, shops, traders, Pokémon Centers or items.
	// Battles open in the battle screen and run themselves (automatic dice and opponents).
	import { explore } from "../explore.svelte"
	import { battle } from "../battle.svelte"
	import { game } from "../store.svelte"
	import { spriteOf } from "../gameData"
	import { BIOME_EMOJI, DIR_LABEL, KIND_LABEL, type Dir } from "../tools/explore"

	let biome = $state("")
	let qty = $state<Record<string, number>>({})
	let give = $state<string>("")

	let x = $derived(explore.mine)
	let me = $derived(game.trainer?.id ?? "")
	let ev = $derived(x?.event ?? null)
	let myVote = $derived(x?.votes[me] ?? null)
	let isLeader = $derived(!!x && x.leader === me)
	let battleLive = $derived(!!x?.encounter_id && battle.live.some((b) => b.id === x!.encounter_id))
	let healthy = $derived(game.party.some((p) => p.hp.current > 0))
	let biomeName = (id: string) => game.data?.biomes.find((b) => b.id === id)?.name ?? "the wilds"
	const nameOf = (id: string) => explore.party.find((m) => m.trainerId === id)?.name ?? "Someone"
	const votersFor = (d: Dir) => Object.entries(x?.votes ?? {}).filter(([, v]) => v === d).map(([t]) => nameOf(t))
	const itemName = (id: string) => game.data?.items.get(id)?.name ?? id
	const itemSprite = (id: string) => game.data?.items.get(id)?.media?.sprite
	const ARROW: Record<Dir, string> = { left: "⬅", forward: "⬆", right: "➡" }

	const setOff = async () => {
		const pick = biome || (() => { const b = explore.biomes; return b.length ? b[Math.floor(Math.random() * b.length)].id : "" })()
		await explore.start(pick)
	}
	const headHome = async () => {
		if (confirm("Head home and leave this expedition?")) await explore.leave()
	}
	const buy = async (itemId: string) => {
		const r = await explore.buy(itemId, qty[itemId] ?? 1)
		if (!r.error) game.notify(`Bought ${qty[itemId] ?? 1}× ${itemName(itemId)}.`)
	}
	const trade = async (offer: number) => {
		if (!give) { explore.error = "Pick one of your Pokémon to give."; return }
		const r = await explore.trade(give, offer)
		if (!r.error) { give = ""; game.notify("Trade complete! Take good care of it.") }
	}
</script>

<div class="panel explore">
	<h2 class="panel-title">Explore</h2>
	{#if !x}
		{#if explore.lastEnded?.event?.kind === "end"}
			<p class="note">🏁 Your last journey is complete ({explore.lastEnded.event.steps ?? explore.lastEnded.step} steps). Ready for another?</p>
		{:else if explore.lastEnded}
			<p class="note bad">You blacked out on your last expedition and hurried back to a Pokémon Center. Your Pokémon are healed.</p>
		{/if}
		{#if !explore.enabled}
			<p class="hint">Your DM has switched exploring off. Battles they start will appear here.</p>
		{:else}
			<p class="hint">Head out on a random adventure: choose a path at every fork and see what you find. Battles run themselves, so you can play on your own or with friends.</p>
			<div class="start">
				<label>Where to?
					<select bind:value={biome}>
						<option value="">🎲 {explore.biomes.length < (game.data?.biomes.length ?? 0) ? "Any of these" : "Anywhere"}</option>
						{#each explore.biomes as b (b.id)}<option value={b.id}>{BIOME_EMOJI[b.id] ?? "🌿"} {b.name}</option>{/each}
					</select>
				</label>
				<button class="btn red" disabled={explore.busy || !healthy} onclick={setOff}>🧭 Set off</button>
			</div>
			{#if game.settings.exploreSteps}<p class="hint">Journeys last {game.settings.exploreSteps} steps.</p>{/if}
			{#if !healthy}<p class="hint">You need a healthy Pokémon in your party first.</p>{/if}
			{#if explore.joinable.length}
				<ul class="list">
					{#each explore.joinable as j (j.id)}
						<li><span>🧭 <b>{j.log[0]?.replace(" set off exploring.", "") ?? "A party"}</b> is exploring {biomeName(j.biome)} <small class="px">{j.members.length} trainer{j.members.length > 1 ? "s" : ""} · step {j.step}</small></span>
							<button class="btn sky sm" disabled={explore.busy || !healthy} onclick={() => explore.join(j.id)}>Join</button></li>
					{/each}
				</ul>
			{/if}
		{/if}
	{:else}
		<div class="scene" data-biome={x.biome}>
			<p class="px where">{BIOME_EMOJI[x.biome] ?? "🌿"} {biomeName(x.biome)} · step {x.step}{x.max_steps ? ` of ${x.max_steps}` : ""}</p>
			{#if !ev}
				<div class="paths">
					{#each x.paths as p (p.dir)}
						<button class="path" class:mine={myVote === p.dir} disabled={explore.busy} onclick={() => explore.vote(p.dir)} aria-label="Go {DIR_LABEL[p.dir]}: {p.hint}">
							<span class="arrow">{ARROW[p.dir]}</span>
							<span class="px dir">{DIR_LABEL[p.dir]}</span>
							<span class="hinttext">{p.hint}</span>
							{#if votersFor(p.dir).length}<span class="px votes">{votersFor(p.dir).join(", ")}</span>{/if}
						</button>
					{/each}
				</div>
			{:else}
				<div class="event">
					<p class="px kind">{KIND_LABEL[ev.kind]}</p>
					<p class="title">{ev.title}</p>
				</div>
			{/if}
			<div class="party">
				{#each explore.party as m (m.trainerId)}
					<div class="member" class:leader={m.trainerId === x.leader}>
						{#if m.party[0]}<img class="sprite mon" src={spriteOf(game.species(m.party[0].speciesId), m.party[0].shiny)} alt="" width="48" height="48" />{/if}
						{#if m.avatar}<img class="sprite tr" src="/assets/trainers/{m.avatar}.png" alt="" width="64" height="64" />{/if}
						<span class="px nm">{m.name}{m.trainerId === x.leader ? " ★" : ""}</span>
					</div>
				{/each}
			</div>
		</div>

		<div class="actions">
			{#if explore.error}<p class="err">{explore.error}</p>{/if}
			{#if !ev}
				{#if x.members.length > 1}
					<p class="hint">{myVote ? `You picked ${DIR_LABEL[myVote].toLowerCase()}. Waiting for the others…` : "Everyone picks a path; the most votes wins."}{isLeader ? " As the leader (★) you can go now." : ""}</p>
					{#if isLeader && myVote}<button class="btn gold" disabled={explore.busy} onclick={() => explore.go(myVote!)}>Go {DIR_LABEL[myVote].toLowerCase()} now ▶</button>{/if}
				{:else}
					<p class="hint">Which way?</p>
				{/if}
			{:else if ev.kind === "wild" || ev.kind === "trainer"}
				{#if battleLive}
					<button class="btn red" onclick={() => battle.open(x!.encounter_id)}>⚔ To the battle!</button>
				{:else if ev.result}
					<p class="note" class:bad={ev.result.outcome === "lost"}>{ev.result.outcome === "won" ? `Victory! Each Pokémon that fought got ${ev.result.xpEach} XP${ev.result.money ? ` and you got ₽${ev.result.money}` : ""}.` : ev.result.outcome === "ran" ? "You got away safely." : "You blacked out…"}</p>
					{#each ev.result.drops ?? [] as d, i (i)}
						<p class="note drop">{#if itemSprite(d.itemId)}<img src={itemSprite(d.itemId)} alt="" width="20" height="20" />{/if} The {d.from} dropped {d.quantity > 1 ? `${d.quantity}× ` : "a "}{itemName(d.itemId)}! {d.trainer} picked it up.</p>
					{/each}
					<button class="btn mint" disabled={explore.busy} onclick={() => explore.next()}>Keep going ▶</button>
				{:else}
					<button class="btn mint" disabled={explore.busy} onclick={() => explore.next()}>Keep going ▶</button>
				{/if}
			{:else if ev.kind === "nothing"}
				<p class="hint">{ev.speciesId ? "Keep your eyes open: one of the next paths might lead to it." : "On you go."}</p>
				<button class="btn mint" disabled={explore.busy} onclick={() => explore.next()}>Keep going ▶</button>
			{:else if ev.kind === "center"}
				{#if ev.done?.healed}<p class="note">Your Pokémon are fighting fit! (HP, status and PP restored.)</p>
				{:else}<button class="btn sky" disabled={explore.busy} onclick={() => explore.heal()}>💗 Heal everyone's Pokémon</button>{/if}
				<button class="btn mint" disabled={explore.busy} onclick={() => explore.next()}>Move on ▶</button>
			{:else if ev.kind === "item"}
				{#if ev.done?.[me]}<p class="note">Got it! It's in your bag.</p>
				{:else}<button class="btn gold" disabled={explore.busy} onclick={() => explore.claim()}>{#if ev.itemId && itemSprite(ev.itemId)}<img src={itemSprite(ev.itemId)} alt="" width="24" height="24" />{/if} Pick it up</button>{/if}
				<button class="btn mint" disabled={explore.busy} onclick={() => explore.next()}>Move on ▶</button>
			{:else if ev.kind === "shop"}
				<p class="hint">{ev.keeper}: "Take a look!" · You have <b>₽{game.trainer?.money.toLocaleString()}</b></p>
				<ul class="list shop">
					{#each ev.stock ?? [] as s (s.itemId)}
						<li>
							<span class="it">{#if itemSprite(s.itemId)}<img src={itemSprite(s.itemId)} alt="" width="24" height="24" />{/if}{itemName(s.itemId)} <small class="px">₽{s.price}</small></span>
							<span class="buy"><input type="number" min="1" max="99" value={qty[s.itemId] ?? 1} oninput={(e) => qty[s.itemId] = Math.max(1, Number(e.currentTarget.value) || 1)} aria-label="How many {itemName(s.itemId)}" />
								<button class="btn gold sm" disabled={explore.busy || (game.trainer?.money ?? 0) < s.price * (qty[s.itemId] ?? 1)} onclick={() => buy(s.itemId)}>Buy</button></span>
						</li>
					{/each}
				</ul>
				<button class="btn mint" disabled={explore.busy} onclick={() => explore.next()}>Leave the shop ▶</button>
			{:else if ev.kind === "trader"}
				{#if ev.done?.[me]}<p class="note">You've traded here.</p>
				{:else}
					<label class="give">You give
						<select bind:value={give}>
							<option value="">— pick one of yours —</option>
							{#each game.party as p (p.id)}<option value={p.id}>{game.pokemonName(p)} (Lv {p.level})</option>{/each}
						</select>
					</label>
				{/if}
				<ul class="list">
					{#each ev.offers ?? [] as o, i (i)}
						<li>
							<span class="it"><img class="sprite" src={spriteOf(game.species(o.pokemon.species_id), !!o.pokemon.shiny)} alt="" width="40" height="40" />{game.species(o.pokemon.species_id)?.name ?? o.pokemon.species_id} <small class="px">Lv {o.pokemon.level}</small></span>
							{#if ev.taken?.includes(i)}<small class="px">Traded</small>
							{:else if !ev.done?.[me]}<button class="btn sky sm" disabled={explore.busy || !give || game.party.length < 1} onclick={() => trade(i)}>Trade</button>{/if}
						</li>
					{/each}
				</ul>
				<button class="btn mint" disabled={explore.busy} onclick={() => explore.next()}>Move on ▶</button>
			{/if}
			<div class="foot">
				<ul class="xlog">{#each x.log.slice(-3) as line, i (i)}<li>{line}</li>{/each}</ul>
				<button class="btn ghost sm" disabled={explore.busy || battleLive} onclick={headHome}>🏠 Head home</button>
			</div>
		</div>
	{/if}
</div>

<style>
	.explore { display: flex; flex-direction: column; }
	.hint { margin: 10px 12px 0; color: var(--g-muted); font-size: 13px; }
	.note { margin: 10px 12px 0; font-size: 14px; color: var(--g-mint); }
	.note.bad { color: var(--g-red); }
	.note.drop { display: flex; align-items: center; gap: 6px; color: var(--g-gold); }
	.err { margin: 8px 12px 0; color: var(--g-red); font-size: 13px; }
	.start { display: flex; flex-wrap: wrap; gap: 8px; align-items: end; margin: 10px 12px; }
	.start label { display: flex; flex-direction: column; gap: 4px; font-size: 13px; flex: 1; min-width: 160px; }
	.list { list-style: none; margin: 10px 12px; padding: 0; display: flex; flex-direction: column; gap: 6px; }
	.list li { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 6px 10px; background: var(--g-panel-2); border: 2px solid var(--g-edge); border-radius: 4px; font-size: 14px; }
	.list small { color: var(--g-gold); font-size: 8px; }
	.it { display: flex; align-items: center; gap: 6px; min-width: 0; }
	.buy { display: flex; gap: 6px; align-items: center; }
	.buy input { width: 56px; }
	.sm { min-height: 32px; padding: 6px 10px; font-size: 8px; }

	.scene { position: relative; margin: 10px 12px 0; min-height: 230px; border: 2px solid var(--g-edge); border-radius: 6px; padding: 8px; display: flex; flex-direction: column; justify-content: space-between; gap: 8px;
		background: linear-gradient(180deg, #7fc6ff 0%, #bfe6ff 38%, #9ed67a 38%, #6fb552 100%); color: #10121b; overflow: hidden; }
	.scene[data-biome="cave"], .scene[data-biome="ruin"], .scene[data-biome="abyss"] { background: linear-gradient(180deg, #2c2a3a 0%, #45405a 38%, #5a5168 38%, #3a3446 100%); color: var(--g-text); }
	.scene[data-biome="ocean"], .scene[data-biome="beach"], .scene[data-biome="lake"], .scene[data-biome="pond"], .scene[data-biome="river"], .scene[data-biome="riverside"], .scene[data-biome="reef"] { background: linear-gradient(180deg, #8fd3ff 0%, #c9ecff 38%, #e8d9a8 38%, #d1bd82 100%); }
	.scene[data-biome="desert"], .scene[data-biome="badland"] { background: linear-gradient(180deg, #ffd38a 0%, #ffe9bf 38%, #e2b56a 38%, #c99349 100%); }
	.scene[data-biome="volcano"] { background: linear-gradient(180deg, #4a1f1f 0%, #8a3a2a 38%, #5a2d24 38%, #3a1c18 100%); color: var(--g-text); }
	.scene[data-biome="glacier"], .scene[data-biome="tundra"], .scene[data-biome="polar-sea"] { background: linear-gradient(180deg, #cfe9ff 0%, #f2fbff 38%, #dfeef8 38%, #b9d6ea 100%); }
	.scene[data-biome="city"], .scene[data-biome="industrial"] { background: linear-gradient(180deg, #9fb0c8 0%, #d3dbe6 38%, #8a929e 38%, #6c737e 100%); }
	.scene[data-biome="forest"], .scene[data-biome="jungle"], .scene[data-biome="woodland"], .scene[data-biome="swamp"] { background: linear-gradient(180deg, #5f9e6a 0%, #8cc48f 38%, #4f8f45 38%, #386e33 100%); }
	.where { margin: 0; font-size: 8px; text-shadow: 0 1px 0 rgb(255 255 255 / 0.4); }
	.paths { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; }
	.path { display: flex; flex-direction: column; align-items: center; gap: 4px; padding: 8px 6px; min-height: 110px; border: 3px solid var(--g-edge); border-radius: 6px; background: rgb(255 255 255 / 0.82); color: #10121b; cursor: pointer; font: inherit; text-align: center; box-shadow: var(--g-bevel); }
	.path:hover:not(:disabled) { transform: translateY(-2px); }
	.path.mine { outline: 3px solid var(--g-gold); }
	.arrow { font-size: 26px; line-height: 1; }
	.dir { font-size: 8px; }
	.hinttext { font-size: 12px; }
	.votes { font-size: 7px; color: #8a5a00; }
	.event { align-self: center; text-align: center; background: rgb(255 255 255 / 0.85); color: #10121b; border: 3px solid var(--g-edge); border-radius: 6px; padding: 8px 14px; max-width: 90%; }
	.event .kind { margin: 0 0 4px; font-size: 8px; color: #b23a3f; }
	.event .title { margin: 0; font-weight: 800; }
	.party { display: flex; justify-content: center; gap: 14px; flex-wrap: wrap; }
	.member { display: grid; grid-template-columns: auto auto; align-items: end; justify-items: center; }
	.member .nm { grid-column: 1 / -1; font-size: 7px; background: rgb(0 0 0 / 0.55); color: #fff; padding: 2px 4px; border-radius: 3px; }
	.member.leader .nm { color: var(--g-gold); }
	.mon { width: 48px; height: 48px; animation: bob 1.2s steps(2) infinite; }
	.tr { width: 64px; height: 64px; }
	@keyframes bob { 50% { transform: translateY(-3px); } }
	@media (prefers-reduced-motion: reduce) { .mon { animation: none; } }
	.actions { display: flex; flex-direction: column; gap: 8px; padding-bottom: 12px; }
	.actions > .btn { margin: 0 12px; }
	.give { display: flex; flex-direction: column; gap: 4px; margin: 8px 12px 0; font-size: 13px; }
	.foot { display: flex; justify-content: space-between; align-items: end; gap: 8px; margin: 4px 12px 0; }
	.xlog { list-style: none; margin: 0; padding: 0; font-size: 12px; color: var(--g-muted); display: flex; flex-direction: column; gap: 2px; min-width: 0; }
	@media (max-width: 420px) { .paths { grid-template-columns: 1fr; } .path { min-height: 0; flex-direction: row; justify-content: flex-start; text-align: left; } }
</style>
