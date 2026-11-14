/**
 * Lead reference generation — extracted from the API route (Phase 4 C1) so
 * manual admin entry and the capture route mint identical references.
 */

import { randomBytes } from "node:crypto";

export function newReference(): string {
  // e.g. CG-7K2M9Q — unambiguous alphabet, 6 chars
  const alphabet = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";
  const bytes = randomBytes(6);
  let out = "";
  for (let i = 0; i < 6; i++) out += alphabet[bytes[i] % alphabet.length];
  return `CG-${out}`;
}
