import fs from "node:fs";

// Hooks run in the interactive shell, so compound commands, aliases and cd in
// functions report the shell's actual directory when control returns.
export function shellQuote(value) {
  return "'" + value.replaceAll("'", "'\\''") + "'";
}

const integration = fs.readFileSync(new URL("./shell-integration.sh", import.meta.url), "utf8");
export function sessionCommand(id) {
  return "sh -c " + shellQuote(integration.replaceAll("SESSION_ID", id));
}

export function shellOutput(id, onPrompt, onStart) {
  const prefix = Buffer.from('\x1b]777;mk-' + id + ';');
  let tail = Buffer.alloc(0);
  return function parse(chunk, flush = false) {
    let data = Buffer.concat([tail, chunk]);
    const parts = [];
    tail = Buffer.alloc(0);
    while (data.length) {
      const at = data.indexOf(prefix);
      if (at < 0) {
        let keep = flush ? 0 : Math.min(prefix.length - 1, data.length);
        while (keep && !data.subarray(-keep).equals(prefix.subarray(0, keep))) keep--;
        parts.push(data.subarray(0, data.length - keep));
        tail = data.subarray(data.length - keep);
        break;
      }
      parts.push(data.subarray(0, at));
      data = data.subarray(at);
      const end = data.indexOf(7, prefix.length);
      if (end < 0 && !flush && data.length < 16384) { tail = data; break; }
      if (end < 0) { parts.push(data); break; }
      const [event, time, encoded, result] = data.toString('ascii', prefix.length, end).split(';');
      const ms = Number(time?.replace(',', '.')) * 1000;
      if (Number.isFinite(ms) && ms > 0 && ms < 8640000000000000) {
        const offset = parts.reduce((n, part) => n + part.length, 0);
        if (event === 'start') parts.push(Buffer.from(onStart(ms, offset)));
        if (event === 'prompt' && encoded) {
          const code = /^\d{1,3}$/.test(result) ? Number(result) : undefined;
          parts.push(Buffer.from(onPrompt(ms, Buffer.from(encoded,'base64').toString(), code, offset)));
        }
      }
      data = data.subarray(end + 1);
    }
    return Buffer.concat(parts);
  };
}
