import { describe, expect, it } from "vitest"
import { scaleFor, viewportContent } from "../uiScale.svelte"

describe("display size", () => {
	it("auto enlarges tablets only, keeping the tablet layout in portrait", () => {
		expect(scaleFor("auto", { coarse: true, shortSide: 820, width: 1180 })).toBe(1.15) // iPad landscape
		const portrait = scaleFor("auto", { coarse: true, shortSide: 820, width: 820 })
		expect(portrait).toBeGreaterThan(1)
		expect(Math.round(820 / portrait)).toBeGreaterThanOrEqual(761) // still the tablet layout
		expect(scaleFor("auto", { coarse: true, shortSide: 390, width: 390 })).toBe(1) // phone
		expect(scaleFor("auto", { coarse: false, shortSide: 1080, width: 1920 })).toBe(1) // computer
		expect(scaleFor("130", { coarse: true, shortSide: 390, width: 390 })).toBe(1.3)
	})
	it("narrows the layout viewport by the scale", () => {
		expect(viewportContent(1, 820)).toBe("width=device-width, initial-scale=1")
		expect(viewportContent(1.15, 1180)).toBe("width=1026")
	})
})
