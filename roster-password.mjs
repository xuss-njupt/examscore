export const rosterHashPattern = /^pbkdf2\$[a-f0-9]{32}\$[a-f0-9]{64}$/;

function hex(buffer) {
  return Array.from(new Uint8Array(buffer), value => value.toString(16).padStart(2, "0")).join("");
}

export async function hashRosterPassword(value, salt = crypto.getRandomValues(new Uint8Array(16))) {
  const material = await crypto.subtle.importKey("raw", new TextEncoder().encode(value), "PBKDF2", false, ["deriveBits"]);
  const result = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations: 600_000 }, material, 256);
  return "pbkdf2$" + hex(salt) + "$" + hex(result);
}
