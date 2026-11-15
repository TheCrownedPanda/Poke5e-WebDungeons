// Shared map: the DM's map on show and the tokens on it, live for everyone in the campaign.
// Images are only fetched when the map on show changes; token moves arrive as small Realtime rows.
import { campaignDb as db, friendlyError } from "./supabase"

export type MapInfo = { id: string, name: string, width: number, height: number, thumb: string | null }
export type MapToken = {
	id: string, campaign_id: string, map_id: string, kind: "trainer" | "pokemon",
	ref_id: string | null, owner_trainer: string | null, label: string, image: string, x: number, y: number,
}

let seq = 0
const clamp = (n: number) => Math.min(1, Math.max(0, n))

class MapState {
	campaignId = $state<string | null>(null)
	maps = $state<MapInfo[]>([])
	/** the active map: what players see */
	currentId = $state<string | null>(null)
	/** DM only: a map being looked at without making it active (null = the active one) */
	viewId = $state<string | null>(null)
	image = $state<string | null>(null)
	tokens = $state<MapToken[]>([])
	error = $state<string | null>(null)
	/** set when the map on show changes (for a "new map" nudge) */
	changedAt = $state(0)
	/** token being dragged on this device: incoming echoes for it are ignored until the drag ends */
	dragging: string | null = null
	private channel: ReturnType<typeof db.channel> | null = null
	private images = new Map<string, string>()
	private pending = new Map<string, { x: number, y: number }>()
	private timer: ReturnType<typeof setTimeout> | undefined

	/** the map on this screen: the DM's preview, else the active one */
	get shownId(): string | null { return this.viewId && this.maps.some((m) => m.id === this.viewId) ? this.viewId : this.currentId }
	get current(): MapInfo | null { return this.maps.find((m) => m.id === this.shownId) ?? null }
	get active(): MapInfo | null { return this.maps.find((m) => m.id === this.currentId) ?? null }

	async watch(campaignId: string) {
		if (this.campaignId === campaignId && this.channel) return
		this.stop()
		this.campaignId = campaignId
		this.images.clear()
		await this.reload()
		this.channel = db.channel(`map:${campaignId}:${++seq}`)
			.on("postgres_changes", { event: "*", schema: "public", table: "campaign_map_state", filter: `campaign_id=eq.${campaignId}` }, () => void this.reload(true))
			.on("postgres_changes", { event: "*", schema: "public", table: "campaign_map_tokens", filter: `campaign_id=eq.${campaignId}` }, (p) => this.apply(p))
			.subscribe((status) => { if (status === "SUBSCRIBED") void this.reload() })
	}

	stop() {
		if (this.channel) void db.removeChannel(this.channel)
		this.channel = null
	}

	private apply(p: { eventType: string, new: unknown, old: unknown }) {
		const row = (p.eventType === "DELETE" ? p.old : p.new) as MapToken
		if (!row?.id) return
		if (p.eventType === "DELETE") { this.tokens = this.tokens.filter((t) => t.id !== row.id); return }
		if (row.map_id !== this.shownId) return
		if (row.id === this.dragging) return
		const i = this.tokens.findIndex((t) => t.id === row.id)
		this.tokens = i < 0 ? [...this.tokens, row] : this.tokens.map((t) => t.id === row.id ? row : t)
	}

	async reload(fromShowChange = false) {
		const id = this.campaignId
		if (!id) return
		const [list, state] = await Promise.all([
			db.from("campaign_maps").select("id, name, width, height, thumb").eq("campaign_id", id).order("name"),
			db.from("campaign_map_state").select("map_id").eq("campaign_id", id).maybeSingle(),
		])
		if (this.campaignId !== id) return
		if (list.error) { this.error = friendlyError(list.error); return }
		this.maps = (list.data ?? []) as MapInfo[]
		const next = (state.data?.map_id as string | null) ?? null
		if (fromShowChange && next && next !== this.currentId) this.changedAt = Date.now()
		this.currentId = next
		await this.loadCurrent()
	}

	/** DM: look at a map without changing what players see (null = back to the active map) */
	async view(mapId: string | null) {
		this.viewId = mapId === this.currentId ? null : mapId
		await this.loadCurrent()
	}

	private async loadCurrent() {
		const mapId = this.shownId
		if (!mapId) { this.image = null; this.tokens = []; return }
		if (!this.images.has(mapId)) {
			const { data } = await db.from("campaign_maps").select("image").eq("id", mapId).maybeSingle()
			if (data?.image) this.images.set(mapId, data.image as string)
		}
		const { data: toks } = await db.from("campaign_map_tokens").select("*").eq("map_id", mapId)
		if (this.shownId !== mapId) return
		this.image = this.images.get(mapId) ?? null
		this.tokens = (toks ?? []) as MapToken[]
	}

	// ---- DM: maps
	async upload(name: string, image: string, width: number, height: number, thumb: string | null = null) {
		const { data, error } = await db.from("campaign_maps").insert({ campaign_id: this.campaignId, name, image, width, height, thumb }).select("id").single()
		if (error) return friendlyError(error)
		this.images.set(data.id as string, image)
		return this.show(data.id as string)
	}
	async show(mapId: string | null) {
		const { error } = await db.from("campaign_map_state").upsert({ campaign_id: this.campaignId, map_id: mapId, updated_at: new Date().toISOString() })
		if (error) return friendlyError(error)
		this.viewId = null
		await this.reload()
		return null
	}
	async rename(mapId: string, name: string) {
		const { error } = await db.from("campaign_maps").update({ name }).eq("id", mapId)
		await this.reload()
		return error ? friendlyError(error) : null
	}
	async remove(mapId: string) {
		const { error } = await db.from("campaign_maps").delete().eq("id", mapId)
		this.images.delete(mapId)
		await this.reload()
		return error ? friendlyError(error) : null
	}

	// ---- tokens
	async place(t: Pick<MapToken, "kind" | "ref_id" | "owner_trainer" | "label" | "image">, at: { x: number, y: number }) {
		if (!this.shownId) return "No map is on show."
		const { data, error } = await db.from("campaign_map_tokens")
			.insert({ ...t, campaign_id: this.campaignId, map_id: this.shownId, x: clamp(at.x), y: clamp(at.y) }).select("*").single()
		if (error) return /duplicate|unique/i.test(error.message) ? "That's already on the map." : friendlyError(error)
		if (!this.tokens.some((x) => x.id === data.id)) this.tokens = [...this.tokens, data as MapToken]
		return null
	}
	/** Moves a token right away on this screen; the server is updated at most every 120 ms while dragging. */
	move(id: string, x: number, y: number) {
		x = clamp(x); y = clamp(y)
		this.tokens = this.tokens.map((t) => t.id === id ? { ...t, x, y } : t)
		this.pending.set(id, { x, y })
		if (!this.timer) this.timer = setTimeout(() => void this.flush(), 120)
	}
	async flush() {
		clearTimeout(this.timer); this.timer = undefined
		const moves = [...this.pending]; this.pending.clear()
		for (const [id, pos] of moves) {
			const { error } = await db.from("campaign_map_tokens").update(pos).eq("id", id)
			if (error) this.error = friendlyError(error)
		}
	}
	async removeToken(id: string) {
		const { error } = await db.from("campaign_map_tokens").delete().eq("id", id)
		if (error) return friendlyError(error)
		this.tokens = this.tokens.filter((t) => t.id !== id)
		return null
	}
}

export const maps = new MapState()

/** Shrinks an uploaded map image (longest side ≤ 4096 px) and makes a small preview for the DM's gallery. */
export async function resizeMapImage(file: File): Promise<{ image: string, width: number, height: number, thumb: string }> {
	const url = URL.createObjectURL(file)
	try {
		const img = await new Promise<HTMLImageElement>((resolve, reject) => {
			const i = new Image(); i.onload = () => resolve(i); i.onerror = () => reject(new Error("That file isn't an image.")); i.src = url
		})
		const scale = Math.min(1, 4096 / Math.max(img.width, img.height))
		const width = Math.round(img.width * scale), height = Math.round(img.height * scale)
		const canvas = document.createElement("canvas")
		canvas.width = width; canvas.height = height
		const g = canvas.getContext("2d")!
		g.fillStyle = "#1a1d2b"; g.fillRect(0, 0, width, height)
		g.imageSmoothingQuality = "high"
		g.drawImage(img, 0, 0, width, height)
		let image = canvas.toDataURL("image/jpeg", 0.85)
		if (image.length > 5_000_000) image = canvas.toDataURL("image/jpeg", 0.7)
		const ts = Math.min(1, 360 / Math.max(width, height))
		const small = document.createElement("canvas")
		small.width = Math.round(width * ts); small.height = Math.round(height * ts)
		small.getContext("2d")!.drawImage(canvas, 0, 0, small.width, small.height)
		return { image, width, height, thumb: small.toDataURL("image/jpeg", 0.75) }
	} finally {
		URL.revokeObjectURL(url)
	}
}
