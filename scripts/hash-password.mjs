import { randomBytes, scrypt as scryptCallback } from "node:crypto";
import { promisify } from "node:util";

const scrypt = promisify(scryptCallback);

if (!process.stdin.isTTY || typeof process.stdin.setRawMode !== "function") {
  console.error("Run this command in an interactive terminal so the password can be entered without echoing it.");
  process.exit(1);
}

function readSecret(prompt) {
  return new Promise((resolve, reject) => {
    let value = "";
    process.stdout.write(prompt);
    process.stdin.setRawMode(true);
    process.stdin.resume();
    const onData = (chunk) => {
      const text = chunk.toString("utf8");
      for (const char of text) {
        if (char === "\u0003") {
          process.stdin.setRawMode(false);
          process.stdin.pause();
          reject(new Error("Cancelled."));
          return;
        }
        if (char === "\r" || char === "\n") {
          process.stdin.off("data", onData);
          process.stdin.setRawMode(false);
          process.stdin.pause();
          process.stdout.write("\n");
          resolve(value);
          return;
        }
        if (char === "\u007f" || char === "\b") value = value.slice(0, -1);
        else if (char >= " ") value += char;
      }
    };
    process.stdin.on("data", onData);
  });
}

let password;
try {
  password = await readSecret("New admin password (input hidden): ");
  const confirmation = await readSecret("Re-enter password: ");
  if (password !== confirmation) throw new Error("Passwords did not match.");
} catch (error) {
  console.error(error instanceof Error ? error.message : "Could not read password.");
  process.exit(1);
}
if (password.length < 14) {
  console.error("Use at least 14 characters.");
  process.exit(1);
}

const salt = randomBytes(16).toString("hex");
const derived = await scrypt(password, salt, 64);
console.log(`\nADMIN_PASSWORD_HASH=scrypt$${salt}$${Buffer.from(derived).toString("hex")}`);
