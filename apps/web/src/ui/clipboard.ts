/** The older way, which also works on plain http: the page answers the browser's own copy. */
const copyByEvent = (text: string): boolean => {
  const answer = (event: ClipboardEvent) => {
    event.clipboardData?.setData("text/plain", text);
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  document.addEventListener("copy", answer, true);
  try {
    return document.execCommand("copy");
  } finally {
    document.removeEventListener("copy", answer, true);
  }
};

/**
 * Copies text to the clipboard. Answers false where the browser refuses (no permission), so the
 * caller can say so instead of claiming it worked.
 */
export const copyText = async (text: string): Promise<boolean> => {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    try {
      return copyByEvent(text);
    } catch {
      return false;
    }
  }
};
