/** Hex SHA-256 of the exact patch text, matching `createHash('sha256').update(patch)` in src/publication-artifact.ts. */
export async function patchSha256(patch: string): Promise<string | null> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) return null;
  const digest = await subtle.digest('SHA-256', new TextEncoder().encode(patch));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}
