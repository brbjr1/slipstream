// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import { copyText } from "./clipboard.ts";

afterEach(() => vi.unstubAllGlobals());

it("copies where the browser has no clipboard to write to (plain http)", async () => {
  vi.stubGlobal("navigator", {});
  const setData = vi.fn<(type: string, text: string) => void>();
  // What a browser does on `execCommand("copy")`: it asks the page what to copy.
  document.execCommand = () =>
    !document.dispatchEvent(
      Object.assign(new Event("copy", { cancelable: true }), { clipboardData: { setData } }),
    );
  expect(await copyText("a link")).toBe(true);
  expect(setData).toHaveBeenCalledWith("text/plain", "a link");
  document.execCommand = () => false;
  expect(await copyText("a link")).toBe(false);
});
