#!/usr/bin/env node
// Print a fresh VAPID key pair for borrow push notifications (worker/DEPLOY.md → 借閱通知（選用）).
// Prints only, never writes a file: paste each value into `wrangler secret put`.
import { generateKeyPairSync } from "node:crypto";

const { publicKey, privateKey } = generateKeyPairSync("ec", {
  namedCurve: "P-256",
});
const pub = publicKey.export({ format: "jwk" });
const priv = privateKey.export({ format: "jwk" });

// The Web Push public key is the uncompressed point 0x04 ‖ x ‖ y, base64url.
const point = Buffer.concat([
  Buffer.from([0x04]),
  Buffer.from(pub.x, "base64url"),
  Buffer.from(pub.y, "base64url"),
]);

console.log(`VAPID_PUBLIC_KEY=${point.toString("base64url")}`);
console.log(`VAPID_PRIVATE_KEY=${priv.d}`);
