// Share link data: UTF-8 text as URL-safe base64 without padding. The same
// code runs in the browser (encoding) and on the server (decoding).

function toUrlSafe(b64: string): string {
  return b64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromUrlSafe(b64: string): string {
  const padded = b64 + "=".repeat((4 - (b64.length % 4)) % 4);
  return padded.replace(/-/g, "+").replace(/_/g, "/");
}

export function encodeUrl(url: string): string {
  let binary = "";
  for (const byte of new TextEncoder().encode(url)) binary += String.fromCharCode(byte);
  return toUrlSafe(btoa(binary));
}

/** The text, or null if it isn't base64. Invalid UTF-8 becomes U+FFFD. */
export function decodeUrl(encoded: string): string | null {
  try {
    const binary = atob(fromUrlSafe(encoded));
    return new TextDecoder().decode(Uint8Array.from(binary, (c) => c.charCodeAt(0)));
  } catch {
    return null;
  }
}
