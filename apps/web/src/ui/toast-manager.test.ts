import { afterEach, expect, it, vi } from "vitest";
import { toast } from "./toast-manager.ts";

afterEach(() => vi.unstubAllGlobals());

it("shows a toast on plain http, where the browser has no crypto.randomUUID", () => {
  vi.stubGlobal("crypto", {});
  const first = toast({ title: "Saved" });
  expect(first).not.toBe("");
  expect(toast({ title: "Saved" })).not.toBe(first);
});
