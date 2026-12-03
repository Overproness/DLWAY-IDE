// Puts text on the clipboard. The async Clipboard API where the page may use it; otherwise the old way, through a hidden text box (an insecure context, a
// browser that refuses the API). Rejects when neither works.
export async function writeClipboard(text: string): Promise<void> {
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return;
    } catch {
      // fall through to the text box
    }
  }
  if (typeof document === "undefined") throw new Error("There is no clipboard here.");
  const box = document.createElement("textarea");
  box.value = text;
  box.setAttribute("readonly", "");
  box.style.cssText = "position:fixed;top:0;left:0;opacity:0;pointer-events:none";
  document.body.appendChild(box);
  box.select();
  const ok = document.execCommand("copy");
  box.remove();
  if (!ok) throw new Error("The browser did not allow copying.");
}
