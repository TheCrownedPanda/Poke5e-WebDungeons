// Display size (owner: "iPads look slightly small"). Scales the whole app on phones and tablets by narrowing the
// layout viewport (meta viewport width = device width ÷ scale), so the browser draws everything larger and the
// layout reflows; popups and full-screen views keep fitting the screen. Desktop browsers ignore the meta viewport,
// so on computers the browser's own zoom (Ctrl +/−) is the way to resize.
// Saved per device. "auto" = the device's own size (no change). It used to enlarge tablets automatically, but older
// iPads (owner: "iPad generation 5 screen scaling weird") handle a resized viewport badly, especially when rotated, so
// enlarging is now only done when someone picks 115% or 130%.

export type UiScale = "auto" | "100" | "115" | "130"
export const UI_SCALES: { id: UiScale, label: string }[] = [
	{ id: "auto", label: "Auto" }, { id: "100", label: "100%" }, { id: "115", label: "115%" }, { id: "130", label: "130%" },
]
const KEY = "poke-dungeons:ui-scale"

/** The zoom factor for a choice on a device (width = CSS px across the screen in its current orientation). */
export function scaleFor(choice: UiScale, device: { coarse: boolean, shortSide: number, width: number }): number {
	void device
	return choice === "auto" ? 1 : Number(choice) / 100
}

/** Meta viewport content for a scale (device width = CSS px width of the screen in its current orientation). */
export function viewportContent(scale: number, deviceWidth: number): string {
	return scale === 1 ? "width=device-width, initial-scale=1" : `width=${Math.round(deviceWidth / scale)}`
}

class UiScaleState {
	choice = $state<UiScale>("auto")

	init() {
		try { const v = localStorage.getItem(KEY); if (v && UI_SCALES.some((s) => s.id === v)) this.choice = v as UiScale } catch { /* private mode */ }
		this.apply()
		window.addEventListener("orientationchange", () => setTimeout(() => this.apply(), 200))
		window.matchMedia("(orientation: landscape)").addEventListener("change", () => this.apply())
	}

	set(choice: UiScale) {
		this.choice = choice
		try { localStorage.setItem(KEY, choice) } catch { /* private mode */ }
		this.apply()
	}

	apply() {
		const meta = document.querySelector<HTMLMetaElement>("meta[name=\"viewport\"]")
		if (!meta) return
		const short = Math.min(screen.width, screen.height), long = Math.max(screen.width, screen.height)
		const landscape = window.matchMedia("(orientation: landscape)").matches
		const width = landscape ? long : short
		const scale = scaleFor(this.choice, { coarse: window.matchMedia("(pointer: coarse)").matches, shortSide: short, width })
		meta.content = viewportContent(scale, width)
	}
}

export const uiScale = new UiScaleState()
