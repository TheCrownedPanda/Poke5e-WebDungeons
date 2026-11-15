// Who is signed in, which campaigns they belong to, and the DM's membership/invite tools.
import { browser } from "$app/environment"
import type { Session } from "@supabase/supabase-js"
import { campaignDb as db, friendlyError, usernameToEmail, USERNAME_PATTERN } from "./supabase"

export type Role = "dm" | "player"
export type Profile = { user_id: string, username: string, display_name: string, is_admin: boolean }
export type Membership = { campaign_id: string, role: Role, campaigns: { id: string, name: string, settings: Record<string, unknown> } }
export type Member = { user_id: string, role: Role, joined_at: string, profile?: Profile }
export type Invite = { code: string, role: Role, created_at: string, expires_at: string, used_by: string | null }

const CURRENT_KEY = "table-companion:campaign"

class SessionState {
	ready = $state(false)
	session = $state<Session | null>(null)
	profile = $state<Profile | null>(null)
	memberships = $state<Membership[]>([])
	currentId = $state<string | null>(null)
	needsSetup = $state(false)
	error = $state<string | null>(null)

	get current(): Membership | null {
		return this.memberships.find((m) => m.campaign_id === this.currentId) ?? null
	}
	get isDm(): boolean { return this.current?.role === "dm" }

	async init() {
		if (this.ready || !browser) return
		try {
			const [{ data: s }, setup] = await Promise.all([db.auth.getSession(), db.rpc("needs_setup")])
			this.needsSetup = setup.data === true
			this.session = s.session
			if (this.session) await this.load()
		} catch (e) {
			this.error = friendlyError(e)
		}
		db.auth.onAuthStateChange((_event, session) => {
			const changedUser = session?.user.id !== this.session?.user.id
			this.session = session
			if (!session) { this.profile = null; this.memberships = [] } else if (changedUser) void this.load()
		})
		this.ready = true
	}

	private async load() {
		const uid = this.session?.user.id
		if (!uid) return
		const [p, m] = await Promise.all([
			db.from("profiles").select("*").eq("user_id", uid).single(),
			db.from("campaign_members").select("campaign_id, role, campaigns(id, name, settings)").eq("user_id", uid),
		])
		if (p.error) throw p.error
		if (m.error) throw m.error
		this.profile = p.data as Profile
		this.memberships = (m.data ?? []) as unknown as Membership[]
		let saved: string | null = null
		try { saved = localStorage.getItem(CURRENT_KEY) } catch { /* private mode */ }
		this.currentId = this.memberships.find((x) => x.campaign_id === saved)?.campaign_id ?? this.memberships[0]?.campaign_id ?? null
	}

	choose(campaignId: string) {
		this.currentId = campaignId
		try { localStorage.setItem(CURRENT_KEY, campaignId) } catch { /* ignore */ }
	}

	// ---------- auth ----------
	async signIn(username: string, password: string): Promise<string | null> {
		const { data, error } = await db.auth.signInWithPassword({ email: usernameToEmail(username), password })
		if (error) return friendlyError(error)
		this.session = data.session
		await this.load()
		return null
	}

	/** Creates an account. Needs an invite code, except for the very first (admin/DM) account on the server. */
	async signUp(input: { username: string, displayName: string, password: string, inviteCode?: string }): Promise<string | null> {
		const username = input.username.trim().toLowerCase()
		if (!USERNAME_PATTERN.test(username)) return "Usernames are 2–32 characters: letters, numbers, dot, dash or underscore."
		if (input.password.length < 6) return "Passwords need at least 6 characters."
		const { data, error } = await db.auth.signUp({
			email: usernameToEmail(username),
			password: input.password,
			options: { data: { username, display_name: input.displayName.trim() || username, invite_code: input.inviteCode?.trim() } },
		})
		if (error) return friendlyError(error)
		this.needsSetup = false
		this.session = data.session
		if (this.session) await this.load()
		return null
	}

	async signOut() {
		await db.auth.signOut()
		this.session = null
		this.profile = null
		this.memberships = []
	}

	/** "Forgot password?": anyone with the server's master code can set a new password, then we sign them in. */
	async masterReset(username: string, code: string, newPassword: string): Promise<string | null> {
		const { error } = await db.rpc("master_reset_password", { _username: username, _code: code, _new_password: newPassword })
		if (error) return friendlyError(error)
		return this.signIn(username, newPassword)
	}

	async hasMasterCode(): Promise<boolean> {
		const { data } = await db.rpc("has_master_reset_code")
		return data === true
	}

	async setMasterCode(code: string | null): Promise<string | null> {
		const { error } = await db.rpc("set_master_reset_code", { _code: code })
		return error ? friendlyError(error) : null
	}

	async resetMemberPassword(userId: string, newPassword: string): Promise<string | null> {
		const { error } = await db.rpc("dm_reset_password", { _user: userId, _new_password: newPassword })
		return error ? friendlyError(error) : null
	}

	async checkInvite(code: string): Promise<string | null> {
		const { data } = await db.rpc("check_invite", { _code: code })
		return (data as string | null) ?? null
	}

	async redeemInvite(code: string): Promise<string | null> {
		const { data, error } = await db.rpc("redeem_invite", { _code: code })
		if (error) return friendlyError(error)
		await this.load()
		this.choose(data as string)
		return null
	}

	// ---------- campaigns ----------
	async createCampaign(name: string): Promise<string | null> {
		const { data, error } = await db.rpc("create_campaign", { _name: name.trim() })
		if (error) return friendlyError(error)
		await this.load()
		this.choose(data as string)
		return null
	}

	async members(): Promise<Member[]> {
		if (!this.currentId) return []
		const { data: rows, error } = await db.from("campaign_members").select("user_id, role, joined_at").eq("campaign_id", this.currentId)
		if (error) throw error
		const ids = (rows ?? []).map((r) => r.user_id)
		const { data: profiles } = await db.from("profiles").select("*").in("user_id", ids)
		return (rows ?? []).map((r) => ({ ...r, profile: profiles?.find((p) => p.user_id === r.user_id) })) as Member[]
	}

	async removeMember(userId: string): Promise<string | null> {
		const { error } = await db.from("campaign_members").delete().eq("campaign_id", this.currentId!).eq("user_id", userId)
		return error ? friendlyError(error) : null
	}

	async invites(): Promise<Invite[]> {
		if (!this.currentId) return []
		const { data, error } = await db.from("campaign_invites").select("code, role, created_at, expires_at, used_by")
			.eq("campaign_id", this.currentId).is("used_by", null).gt("expires_at", new Date().toISOString())
			.order("created_at", { ascending: false })
		if (error) throw error
		return (data ?? []) as Invite[]
	}

	async createInvite(role: Role): Promise<{ code?: string, error?: string }> {
		const { data, error } = await db.rpc("create_invite", { _campaign: this.currentId, _role: role })
		return error ? { error: friendlyError(error) } : { code: data as string }
	}

	async revokeInvite(code: string) {
		await db.from("campaign_invites").delete().eq("code", code)
	}
}

export const sessionState = new SessionState()
