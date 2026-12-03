import { default as HanziWriter } from "hanzi-writer";
import type { CharDrawing } from "../../shared/site-data-shape.ts";

// 20% slower than default
const STROKE_SPEED = 1.4 / 1.2;
const STROKE_PAUSE_MS = 108;
const ROUNDS = 3;
const ROUND_GAP_MS = 2000;
const BOX_PIXELS = 62;
const BOX_PADDING = 4;

export type StrokeDrawing = {
	play: () => void;
	stop: () => void;
};

export function drawStrokes(
	box: HTMLElement,
	character: string,
	drawing: CharDrawing,
	animate: boolean,
): StrokeDrawing {
	const style = getComputedStyle(box);
	const writer = HanziWriter.create(box, character, {
		width: BOX_PIXELS,
		height: BOX_PIXELS,
		padding: BOX_PADDING,
		showOutline: true,
		showCharacter: !animate,
		strokeAnimationSpeed: STROKE_SPEED,
		delayBetweenStrokes: STROKE_PAUSE_MS,
		strokeColor: style.color || "#555",
		outlineColor: style.getPropertyValue("--mark-muted").trim() || "#ddd",
		charDataLoader: (_character, onLoad) => onLoad(drawing),
	});
	let timer = 0;
	let stopped = false;
	function round(left: number) {
		void writer.animateCharacter({
			onComplete: ({ canceled }) => {
				if (canceled || stopped || left <= 1) return;
				timer = window.setTimeout(() => round(left - 1), ROUND_GAP_MS);
			},
		});
	}
	function play() {
		window.clearTimeout(timer);
		stopped = false;
		round(ROUNDS);
	}
	function stop() {
		stopped = true;
		window.clearTimeout(timer);
		writer.pauseAnimation().catch(() => undefined);
	}
	if (animate) play();
	return { play: play, stop: stop };
}
