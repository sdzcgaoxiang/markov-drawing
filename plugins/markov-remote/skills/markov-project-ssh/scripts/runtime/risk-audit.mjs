import { stripVTControlCharacters } from "node:util";

const defaultRules = [
  "rm", "rmdir", "del", "erase", "Remove-Item", "shred", "truncate",
  "mkfs", "mkfs.*", "wipefs", "format", "dd",
  "shutdown", "reboot", "poweroff", "halt",
  "git reset --hard", "git clean", "docker rm", "docker rmi",
  "docker system prune", "kubectl delete", "dropdb",
];

const tokenPattern = /(?:'[^']*'|"(?:[^"\\]|\\.)*"|\\.|[^\s;|&()"'\\])+|[;&|()\n]/g;
const separators = /^[;&|()\n]$/;
const assignment = /^[A-Za-z_]\w*=/;
const shellWords = new Set(["!", "if", "then", "elif", "else", "while", "until", "do", "{"]);
const wrappers = new Set(["sudo", "doas", "env", "command", "exec", "nohup", "time"]);
const wrapperOptionValues = new Set([
  "-u", "-g", "-h", "-p", "-C", "-T", "-R", "-D", "--user", "--group",
  "--host", "--prompt", "--close-from", "--command-timeout", "--chroot",
  "--chdir", "--unset", "--argv0",
]);

function executable(token) {
  return token.split(/[\\/]/).at(-1).toLowerCase();
}

function unwrapCommand(tokens) {
  let index = 0;
  while (tokens[index]) {
    const word = tokens[index];
    const name = executable(word);
    if (assignment.test(word) || shellWords.has(name)) {
      index++;
    } else if (wrappers.has(name)) {
      index++;
      while (tokens[index]?.startsWith("-")) {
        const option = tokens[index++];
        if (option === "--") break;
        if (wrapperOptionValues.has(option)) index++;
      }
    } else if ((name === "cmd" || name === "cmd.exe") && /^\/[ck]$/i.test(tokens[index + 1] || "")) {
      index += 2;
    } else {
      return [name, ...tokens.slice(index + 1).map((arg) => arg.toLowerCase())];
    }
  }
  return [];
}

function commandSegments(input) {
  const segments = [];
  let args = [];
  let comment = false;
  for (const [token] of input.matchAll(tokenPattern)) {
    if (token === "\n") comment = false;
    if (comment) continue;
    if (token.startsWith("#")) {
      comment = true;
      continue;
    }
    if (separators.test(token)) {
      if (args.length) segments.push(unwrapCommand(args));
      args = [];
    } else {
      args.push(token.replace(/'([^']*)'|"((?:[^"\\]|\\.)*)"|\\(.)/g,
        (_, single, double, escaped) => single ?? double ?? escaped));
    }
  }
  if (args.length) segments.push(unwrapCommand(args));
  return segments;
}

function compile(rules) {
  return rules.map((rule) => {
    const [name, ...args] = rule.toLowerCase().split(" ");
    return { rule, prefixes: [executable(name), ...args] };
  });
}

function matchedRules(command, compiled) {
  const segments = commandSegments(command);
  return compiled.filter(({ prefixes }) => segments.some((segment) =>
    prefixes.every((token, index) => token.endsWith("*")
      ? segment[index]?.startsWith(token.slice(0, -1))
      : segment[index] === token),
  )).map(({ rule }) => rule);
}

export function createRiskAudit(db, event) {
  db.exec("CREATE TABLE IF NOT EXISTS risk_audit (id INTEGER PRIMARY KEY CHECK(id=1), enabled INTEGER NOT NULL, rules TEXT NOT NULL)");
  db.prepare("INSERT OR IGNORE INTO risk_audit VALUES (1, 1, ?)").run(JSON.stringify(defaultRules));
  const row = db.prepare("SELECT enabled, rules FROM risk_audit WHERE id=1").get();
  let settings = { enabled: Boolean(row.enabled), rules: JSON.parse(row.rules) };
  let compiled = compile(settings.rules);

  return {
    get() {
      return { ...settings, defaults: defaultRules };
    },
    save(body) {
      const { enabled, rules: requested } = body ?? {};
      if (typeof enabled !== "boolean" || !Array.isArray(requested) || requested.length > 100) {
        throw Error("请填写有效的审计开关和规则");
      }
      const rules = [];
      for (const item of requested) {
        if (typeof item !== "string" || item.length > 160 || /[\r\n]/.test(item)) {
          throw Error("每条规则须为一行且不超过 160 字符");
        }
        const rule = item.trim().replace(/\s+/g, " ");
        if (!rule) continue;
        if (!/^[\w./@:+-]+\*?(?: [\w./@:+-]+\*?)*$/.test(rule)) {
          throw Error("规则仅支持命令前缀，通配符 * 放在词尾");
        }
        if (!rules.some((saved) => saved.toLowerCase() === rule.toLowerCase())) rules.push(rule);
      }
      db.prepare("UPDATE risk_audit SET enabled=?, rules=? WHERE id=1")
        .run(Number(enabled), JSON.stringify(rules));
      settings = { enabled, rules };
      compiled = compile(rules);
      return { ...settings, defaults: defaultRules };
    },
    check(id, actor, command) {
      if (!settings.enabled || !compiled.length) return;
      const hits = matchedRules(command, compiled);
      if (hits.length) event(id, actor, "高危指令 [" + hits.join("、") + "] " + command);
      return hits.length > 0;
    },
  };
}

const shellPrompt = /^(?:\[[^\]\n]+\]|[\w.-]+@[\w.-]+:[^#$%]*|[~\/][^#$%]*|) *[#$%][ \t]+(.+)$|^[\w~:/.@-]+>[ \t]+(.+)$/;

function visibleLine(line) {
  const characters = [];
  for (const char of stripVTControlCharacters(line)) {
    if (char === "\b" || char === "\x7f") characters.pop();
    else if (char >= " " || char === "\t") characters.push(char);
  }
  return characters.join("");
}

export function createEchoedCommandAudit(record) {
  const decoder = new TextDecoder();
  let line = "";
  let clipped = false;
  let expected;
  return {
    expect(actor) {
      expected = { actor, expires: Date.now() + 2000 };
    },
    observe(bytes) {
      const text = decoder.decode(bytes, { stream: true });
      const parts = text.split("\n");
      for (const [index, part] of parts.entries()) {
        if (!clipped && line.length + part.length <= 8192) line += part;
        else clipped = true;
        if (index === parts.length - 1) break;
        if (expected && expected.expires >= Date.now() && !clipped) {
          const match = visibleLine(line).match(shellPrompt);
          const command = (match?.[1] ?? match?.[2])?.trim();
          if (command) record(expected.actor, command);
        }
        expected = undefined;
        line = "";
        clipped = false;
      }
    },
  };
}
