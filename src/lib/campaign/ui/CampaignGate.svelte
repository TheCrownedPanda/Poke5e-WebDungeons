<script lang="ts">
	// Shown when a signed-in account has no campaign yet: the admin creates one, a player enters a code.
	import { sessionState as s } from "../session.svelte"

	let name = $state("")
	let code = $state("")
	let error = $state<string | null>(null)
	let busy = $state(false)

	const create = async (e: SubmitEvent) => {
		e.preventDefault()
		busy = true
		error = await s.createCampaign(name)
		busy = false
	}
	const join = async (e: SubmitEvent) => {
		e.preventDefault()
		busy = true
		error = await s.redeemInvite(code)
		busy = false
	}
</script>

<div class="gate">
	{#if s.profile?.is_admin}
		<form class="panel box" onsubmit={create}>
			<h2 class="px">Start a campaign</h2>
			<p class="hint">You're the Dungeon Master. Name your campaign, then invite your players from the Campaign menu.</p>
			<label><span class="px">Campaign name</span><input bind:value={name} required maxlength="80" placeholder="e.g. Kanto Adventures" /></label>
			<button class="btn red" disabled={busy}>Create campaign</button>
		</form>
	{/if}
	<form class="panel box" onsubmit={join}>
		<h2 class="px">Join with a code</h2>
		<label><span class="px">Invite code</span><input bind:value={code} required maxlength="12" autocapitalize="characters" /></label>
		<button class="btn sky" disabled={busy}>Join</button>
	</form>
	{#if error}<p class="error" role="alert">{error}</p>{/if}
	<button class="btn ghost" onclick={() => s.signOut()}>Sign out</button>
</div>

<style>
	.gate { margin: auto; width: min(440px, 100%); padding: 24px 16px; display: flex; flex-direction: column; gap: 16px; overflow-y: auto; }
	.box { padding: 16px; display: flex; flex-direction: column; gap: 12px; }
	h2 { font-size: 11px; margin: 0; color: var(--g-gold); }
	.hint { margin: 0; color: var(--g-muted); font-size: 14px; }
	label { display: flex; flex-direction: column; gap: 6px; }
	label > span { font-size: 8px; color: var(--g-muted); text-transform: uppercase; }
	.error { margin: 0; color: #fff; background: var(--g-red-dark); padding: 8px 10px; border-radius: 4px; }
</style>
