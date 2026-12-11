import { beforeEach, expect, it, vi } from "vitest";
import {
  readBuilderPanelState,
  writeBuilderPanelState,
} from "./BuilderSidebar";

beforeEach(() => localStorage.clear());
it("builder_panel_state scopes valid preferences to the viewer", () => {
  const state = {
    sidebarOpen: false,
    checkpointsOpen: false,
    previewOpen: true,
    tab: "preview" as const,
  };
  writeBuilderPanelState("a", state);
  expect(readBuilderPanelState("a")).toEqual(state);
  expect(readBuilderPanelState("b").sidebarOpen).toBe(true);
});
it("builder_panel_state tolerates invalid JSON, unknown shapes and blocked storage", () => {
  writeBuilderPanelState("a", {
    sidebarOpen: false,
    checkpointsOpen: false,
    previewOpen: true,
    tab: "preview",
  });
  const key = localStorage.key(0)!;
  for (const value of [
    "{",
    "null",
    "[]",
    '{"sidebarOpen":"false","tab":"unknown"}',
  ]) {
    localStorage.setItem(key, value);
    expect(readBuilderPanelState("a")).toEqual(readBuilderPanelState("new"));
  }
  const get = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
    throw new Error("blocked");
  });
  expect(readBuilderPanelState("a").sidebarOpen).toBe(true);
  get.mockRestore();
  const set = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new Error("quota");
  });
  expect(() =>
    writeBuilderPanelState("a", readBuilderPanelState("new")),
  ).not.toThrow();
  set.mockRestore();
});
