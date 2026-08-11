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
