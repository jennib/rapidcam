/**
 * Copy text to the clipboard, with a fallback for older browsers and
 * non-secure (HTTP) contexts where the async Clipboard API is unavailable.
 * Resolves to whether it was copied: the browser may refuse.
 */
export async function copyToClipboard(text: string): Promise<boolean> {
  if (navigator.clipboard?.writeText) {
    return navigator.clipboard.writeText(text).then(
      () => true,
      () => false,
    );
  }
  const ta = document.createElement("textarea");
  ta.value = text;
  ta.style.cssText = "position:fixed;left:-9999px;";
  document.body.appendChild(ta);
  ta.select();
  let copied = false;
  try {
    copied = document.execCommand("copy");
  } catch {
    /* refused: copied stays false */
  }
  document.body.removeChild(ta);
  return copied;
}
