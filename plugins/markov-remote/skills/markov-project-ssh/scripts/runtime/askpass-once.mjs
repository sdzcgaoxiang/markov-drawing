import net from "node:net";

const prompt = process.argv[2] || "";
const port = Number(process.env.MARKOV_SSH_ASKPASS_PORT || 0);
const token = process.env.MARKOV_SSH_ASKPASS_TOKEN || "";

if (!/password:\s*$/i.test(prompt) || !Number.isInteger(port) || port < 1 || port > 65535 || !token) {
  process.exit(2);
}

const socket = net.createConnection({ host: "127.0.0.1", port });
socket.setTimeout(5000);
const chunks = [];

socket.on("connect", () => {
  socket.write(token + "\n");
});
socket.on("data", (chunk) => {
  chunks.push(chunk);
});
socket.on("end", () => {
  const secret = Buffer.concat(chunks);
  if (!secret.length) process.exit(1);
  process.stdout.write(secret);
  process.stdout.write("\n");
  secret.fill(0);
  process.exit(0);
});
socket.on("timeout", () => {
  socket.destroy();
  process.exit(1);
});
socket.on("error", () => {
  process.exit(1);
});
