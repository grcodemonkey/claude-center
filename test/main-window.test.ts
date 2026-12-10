import { expect, it, vi } from "vitest";

// The real "electron" module is a path string in Node; mock the parts index.ts touches.
vi.mock("electron", () => ({
  app: { whenReady: () => new Promise(() => {}), on: vi.fn(), setName: vi.fn() },
  BrowserWindow: vi.fn(),
}));

it("opens an isolated, sandboxed window with no Node in the renderer", async () => {
  const { mainWindowOptions } = await import("../src/main/index");
  expect(mainWindowOptions.title).toBe("Claude Center");
  expect(mainWindowOptions.webPreferences).toMatchObject({
    contextIsolation: true,
    nodeIntegration: false,
    sandbox: true,
  });
});
