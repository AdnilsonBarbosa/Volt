/**
 * jsdom stubs for browser APIs the UI relies on but jsdom does not implement.
 * Kept minimal — anything stubbed here is a real API in the shipped app.
 */
import { afterEach } from "vitest";
import { cleanup } from "@testing-library/react";

// Vitest runs without globals, so Testing Library's automatic teardown is not
// registered. Without this, every test renders on top of the previous DOM.
afterEach(cleanup);

class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}

if (!("ResizeObserver" in globalThis)) {
  (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = ResizeObserverStub;
}

if (!Element.prototype.scrollIntoView) {
  Element.prototype.scrollIntoView = function scrollIntoView() {};
}

// jsdom gives a Range no geometry at all. CodeMirror's hover tooltip measures
// one on a timer, which can fire after the test that opened the editor is
// over — an unhandled exception that fails the run while every test passes.
// An empty list is the honest answer here: there is no layout to report.
if (!Range.prototype.getClientRects) {
  Range.prototype.getClientRects = function getClientRects() {
    return Object.assign([], { item: () => null }) as unknown as DOMRectList;
  };
}

if (!Range.prototype.getBoundingClientRect) {
  Range.prototype.getBoundingClientRect = function getBoundingClientRect() {
    return { x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 } as DOMRect;
  };
}
