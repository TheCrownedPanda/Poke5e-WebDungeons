<script lang="ts">
	// Campaign menu: switch campaign, see members; the DM also invites, removes players and creates campaigns.
	import { sessionState as s, type Invite, type Member, type Role } from "../session.svelte"

	let { onclose }: { onclose: () => void } = $props()
	let dialog: HTMLDialogElement
	let members = $state<Member[]>([])
	let invites = $state<Invite[]>([])
	let fresh = $state<string | null>(null)
	let error = $state<string | null>(null)
	let newName = $state("")

	const refresh = async () => {
		try {
			members = await s.members()
			invites = s.isDm ? await s.invites() : []
		} catch (e) {
			error = e instanceof Error ? e.message : String(e)
		}
	}

	$effect(() => {
		dialog?.showModal()
	})
	$effect(() => {
		void s.currentId
		void refresh()
	})

	const invite = async (role: Role) => {
		const r = await s.createInvite(role)
		error = r.error ?? null
		fresh = r.code ?? null
		await refresh()
	}
	const inviteLink = (code: string) => `${window.location.origin}/play?invite=${code}`
	const copy = (text: string) => navigator.clipboard?.writeText(text).catch(() => {})
	let hasMaster = $state(false)
	let masterCode = $state("")
	let notice = $state<string | null>(null)
	$effect(() => {
		if (s.profile?.is_admin) s.hasMasterCode().then((v) => hasMaster = v)
	})
	const saveMaster = async (e: SubmitEvent) => {
		e.preventDefault()
		error = await s.setMasterCode(masterCode)
		if (!error) { hasMaster = true; notice = "Master reset code saved. Keep it somewhere safe."; masterCode = "" }
	}
	const resetPassword = async (m: Member) => {
		const pw = prompt(`New password for ${m.profile?.display_name ?? "this player"} (at least 6 characters):`)
		if (!pw) return
		error = await s.resetMemberPassword(m.user_id, pw)
		notice = error ? null : `Password changed for @${m.profile?.username}. Tell them their new password.`
	}

	const remove = async (m: Member) => {
		if (!confirm(`Remove ${m.profile?.display_name ?? "this player"} from the campaign?`)) return
		error = await s.removeMember(m.user_id)
		await refresh()
	}
</script>

<dialog bind:this={dialog} class="game-dialog" onclose={onclose} aria-label="Campaign">
	<header class="head">
		<h2 class="px">Campaign</h2>
		<button class="btn ghost" onclick={() => dialog.close()} aria-label="Close">✕</button>
	</header>

	<div class="body scroll">
		{#if s.memberships.length > 1}
			<label class="row">
				<span class="px">Playing</span>
				<select value={s.currentId} onchange={(e) => s.choose(e.currentTarget.value)}>
					{#each s.memberships as m (m.campaign_id)}<option value={m.campaign_id}>{m.campaigns.name} ({m.role.toUpperCase()})</option>{/each}
				</select>
			</label>
		{:else}
			<p class="name">{s.current?.campaigns.name} <span class="chip" style:background={s.isDm ? "var(--g-red-dark)" : "#2f7fd0"}>{s.current?.role}</span></p>
		{/if}

		<section>
			<h3 class="px">Members</h3>
			<ul class="list">
				{#each members as m (m.user_id)}
					<li>
						<span class="who">{m.profile?.display_name ?? "Unknown"} <small>@{m.profile?.username}</small></span>
						<span class="chip" style:background={m.role === "dm" ? "var(--g-red-dark)" : "#2f7fd0"}>{m.role}</span>
						{#if s.isDm && m.user_id !== s.profile?.user_id}
							<button class="btn ghost small" onclick={() => resetPassword(m)}>Reset PW</button>
							<button class="btn ghost small" onclick={() => remove(m)}>Remove</button>
						{/if}
					</li>
				{/each}
			</ul>
		</section>

		{#if s.isDm}
			<section>
				<h3 class="px">Invite</h3>
				<div class="pair">
					<button class="btn mint" onclick={() => invite("player")}>New player code</button>
					<button class="btn ghost" onclick={() => invite("dm")}>Co-DM code</button>
				</div>
				{#if fresh}
					<div class="fresh">
						<p class="code px">{fresh}</p>
						<p class="hint">Players open the app, tap <b>Have an invite code?</b> and enter this, or use the link. Single use, valid 14 days.</p>
						<div class="pair">
							<button class="btn" onclick={() => copy(fresh!)}>Copy code</button>
							<button class="btn" onclick={() => copy(inviteLink(fresh!))}>Copy link</button>
						</div>
					</div>
				{/if}
				{#if invites.length}
					<ul class="list">
						{#each invites as i (i.code)}
							<li>
								<span class="who px code-sm">{i.code}</span>
								<span class="chip" style:background={i.role === "dm" ? "var(--g-red-dark)" : "#2f7fd0"}>{i.role}</span>
								<button class="btn ghost small" onclick={async () => { await s.revokeInvite(i.code); await refresh() }}>Revoke</button>
							</li>
						{/each}
					</ul>
				{/if}
			</section>
		{/if}

		{#if s.profile?.is_admin}
			<section>
				<h3 class="px">New campaign</h3>
				<form class="pair" onsubmit={async (e) => { e.preventDefault(); error = await s.createCampaign(newName); newName = ""; await refresh() }}>
					<input bind:value={newName} placeholder="Campaign name" required maxlength="80" />
					<button class="btn">Create</button>
				</form>
			</section>
		{/if}

		{#if s.profile?.is_admin}
			<section>
				<h3 class="px">Master reset code</h3>
				<p class="hint">
					{hasMaster ? "Set. " : "Not set. "}Anyone with this code can reset any account's password from “Forgot password?” on the sign-in screen. Only the hash is stored, so if you forget it, just set a new one here.
				</p>
				<form class="pair" onsubmit={saveMaster}>
					<input bind:value={masterCode} placeholder={hasMaster ? "New master code" : "Choose a master code"} minlength="6" required autocomplete="off" />
					<button class="btn gold">{hasMaster ? "Change" : "Set code"}</button>
				</form>
			</section>
		{/if}

		{#if notice}<p class="notice" role="status">{notice}</p>{/if}
		{#if error}<p class="error" role="alert">{error}</p>{/if}
	</div>

	<footer class="foot">
		<span class="px me">@{s.profile?.username}</span>
		<button class="btn ghost" onclick={() => { dialog.close(); s.signOut() }}>Sign out</button>
	</footer>
</dialog>

<style>
	.game-dialog {
		width: min(480px, calc(100vw - 24px));
		max-height: calc(100dvh - 24px);
		padding: 0;
		color: var(--g-text);
		background: var(--g-panel);
		border: 2px solid var(--g-edge);
		box-shadow: 0 0 0 2px var(--g-line), 0 12px 40px rgb(0 0 0 / 0.6);
		border-radius: 8px;
		flex-direction: column;
	}
	.game-dialog[open] { display: flex; }
	.game-dialog::backdrop { background: rgb(5 6 12 / 0.7); }
	.head, .foot { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 10px 12px; }
	.head { border-bottom: 2px solid var(--g-edge); }
	.foot { border-top: 2px solid var(--g-edge); }
	h2 { font-size: 12px; margin: 0; }
	h3 { font-size: 9px; color: var(--g-muted); text-transform: uppercase; margin: 0 0 8px; }
	.body { padding: 12px; display: flex; flex-direction: column; gap: 18px; overflow-y: auto; }
	.name { margin: 0; font-size: 18px; font-weight: 700; display: flex; gap: 8px; align-items: center; }
	.row { display: flex; flex-direction: column; gap: 6px; }
	.row span { font-size: 8px; color: var(--g-muted); }
	.list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 6px; }
	.list li { display: flex; align-items: center; gap: 8px; padding: 6px 10px; background: var(--g-panel-2); border: 2px solid var(--g-edge); border-radius: 4px; }
	.who { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; }
	.who small { color: var(--g-muted); }
	.small { min-height: 30px; padding: 6px 8px; font-size: 8px; }
	.pair { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
	.pair input { min-width: 0; }
	.fresh { margin-top: 10px; padding: 12px; background: #141826; border: 2px dashed var(--g-gold); border-radius: 6px; display: flex; flex-direction: column; gap: 8px; }
	.code { font-size: 22px; letter-spacing: 0.15em; text-align: center; color: var(--g-gold); margin: 4px 0; }
	.code-sm { font-size: 10px; letter-spacing: 0.1em; }
	.hint { margin: 0; color: var(--g-muted); font-size: 13px; }
	.error { margin: 0; color: #fff; background: var(--g-red-dark); padding: 8px 10px; border-radius: 4px; }
	.me { font-size: 8px; color: var(--g-muted); }
	.notice { margin: 0; color: #0d2a1e; background: var(--g-mint); padding: 8px 10px; border-radius: 4px; }
	.hint + .pair { margin-top: 8px; }
</style>
