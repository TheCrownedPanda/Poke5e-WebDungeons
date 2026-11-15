import { describe, expect, it } from "vitest"
import { scaleFor, viewportContent } from "../uiScale.svelte"

describe("display size", () => {
	it("auto leaves every device at its own size; a chosen size applies everywhere", () => {
		expect(scaleFor("auto", { coarse: true, shortSide: 768, width: 1024 })).toBe(1) // iPad (5th gen) landscape
		expect(scaleFor("auto", { coarse: true, shortSide: 768, width: 768 })).toBe(1) // portrait
		expect(scaleFor("auto", { coarse: true, shortSide: 390, width: 390 })).toBe(1) // phone
		expect(scaleFor("115", { coarse: true, shortSide: 768, width: 1024 })).toBe(1.15)
		expect(scaleFor("130", { coarse: true, shortSide: 390, width: 390 })).toBe(1.3)
	})
	it("narrows the layout viewport by the scale", () => {
		expect(viewportContent(1, 820)).toBe("width=device-width, initial-scale=1")
		expect(viewportContent(1.15, 1180)).toBe("width=1026")
	})
})
