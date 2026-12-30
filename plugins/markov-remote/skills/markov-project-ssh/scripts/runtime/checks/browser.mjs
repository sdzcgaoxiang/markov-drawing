// Optional UI check. Requires Playwright, Chrome and a POSIX shell. Never connects to SSH.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { spawn, execFile } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
const { chromium } = createRequire(import.meta.url)("playwright");
const dir = await fs.mkdtemp(path.join(os.tmpdir(), "markov-ui-"));
const project = fileURLToPath(new URL("../", import.meta.url));
const screenshots = process.env.MARKOV_SCREENSHOTS;
const errors = [];
let service, browser;
try {
  await fs.writeFile(path.join(dir, "scp"), `#!/bin/sh
for arg do last=$arg; done
printf 'sample' > "$last"
`, { mode: 0o700 });
  await fs.writeFile(path.join(dir, "ssh"), `#!/bin/sh
if [ "$1" = -G ]; then
  printf 'hostname compute.local\\nuser demo\\nport 22\\n'
  exit
fi
for arg do last=$arg; done
if [ "$last" = "echo test-review" ]; then
  printf 'test-review\\n'
  exit
fi
printf 'Local SSH simulation  /  demo environment\\r\\n'
while true; do
  printf 'demo@compute:~$ '
  IFS= read -r line || break
  if [ "$line" = "make check" ]; then
    printf 'Checking simulation inputs...\\n  hardware     OK\\n  model        OK\\n  parallelism  OK\\n\\n\\033[32mAll checks passed.\\033[0m\\n'
  else
    printf 'Received %s\\n' "$line"
  fi
done
`, { mode: 0o700 });
  const listener = net.createServer().listen(0, "127.0.0.1");
  await once(listener, "listening");
  const port = String(listener.address().port);
  await new Promise(resolve => listener.close(resolve));
  const origin = "http://127.0.0.1:" + port;
  const env = { ...process.env, MARKOV_SSH_PORT: port, MARKOV_SSH_DATA: path.join(dir, "audit"),
    PATH: dir + path.delimiter + process.env.PATH };
  service = spawn(process.execPath, ["server.mjs"], { env, cwd: project, stdio: ["ignore", "pipe", "inherit"] });
  await Promise.race([once(service.stdout, "data"), once(service, "exit").then(() => { throw Error("service stopped"); })]);
  const cli = async (name, task, ...args) => JSON.parse((await promisify(execFile)(process.execPath, ["manage.mjs", ...args],
    { cwd: project, env: { ...env, CODEX_THREAD_ID: name, MARKOV_SSH_TASK: task, MARKOV_SSH_AGENT: "" } })).stdout);
  const host = "demo-compute";
  await cli("a", "", "host", "add", host);
  await cli("a", "", "host", "add", "demo-storage");
  const open = async (name, task, h = host) => (await cli(name, task, "terminal", "connect", h)).session;
  const one = await open("a", "训练基线");
  const two = await open("b", "推理仿真");
  const common = (await cli("team", "联调终端", "terminal", "connect", host, "--shared", "training")).session;
  const cloud = await open("c", "环境检查", "demo-storage");
  browser = await chromium.launch({ channel: "chrome", headless: true });
  const context = await browser.newContext({ viewport: { width: 1400, height: 928 }, locale: "zh-CN" });
  const page = await context.newPage();
  page.on("pageerror", error => errors.push(error.message));
  page.setDefaultTimeout(4000);
  const shot = async file => {
    if (!screenshots) return;
    await fs.mkdir(screenshots, { recursive: true });
    await page.mouse.move(0, 0);
    await page.screenshot({ path: path.join(screenshots, file + ".png"), fullPage: true, animations: "disabled" });
  };
  await page.goto(origin + "/?host=" + host);
  const tab = id => page.locator('#sessionTabs [data-session="' + id + '"]');
  const ctrl = page.locator("#terminalControl");
  const active = () => page.locator('#sessionTabs [aria-pressed="true"]').getAttribute("data-session");
  await tab(one.id).click();
  await page.getByText("只读旁观", { exact: true }).waitFor();
  await cli("b", "", "terminal", "exec", two.id, "nvidia-smi", "--purpose", "核对推理卡的显存余量");
  await cli("b", "", "terminal", "report", two.id, "waiting", "等待空闲设备后启动推理");
  await cli("team", "", "terminal", "exec", common.id, "git status --short", "--purpose", "确认将要同步的文件");
  await cli("c", "", "terminal", "report", cloud.id, "blocked", "远端数据盘未挂载");
  await cli("a", "", "terminal", "exec", one.id, "pwd");
  await page.locator("#focusPurpose").filter({hasText:"确认当前环境"}).waitFor();
  await cli("a", "", "terminal", "exec", one.id, "make check", "--purpose", "检查训练基线的配置和并行参数");
  await page.locator("#persistentScreen .xterm-rows").getByText("All checks passed.", { exact: false }).first().waitFor();
  await page.locator("#sessionActivity").filter({ hasText: "1 个页面" }).waitFor();
  await page.locator("#recentList button").first().waitFor({state:"attached"});
  assert.match(await tab(common.id).innerText(), /共享/);
  await page.locator("#focusPurpose").filter({hasText:"检查训练基线的配置和并行参数"}).waitFor();
  assert.equal(await page.locator("#focusCommand").innerText(),"make check");
  assert.equal(await page.locator("#focusState").innerText(),"已提交");
  await page.locator("#toggleSteps").click();
  assert.ok(await page.locator("#focusSteps").getByText("pwd", { exact:true }).isVisible());
  await shot("agent-steps");
  await page.locator("#toggleSteps").click();
  await page.locator("#attentionCount").filter({hasText:"2 需关注"}).waitFor();
  assert.match(await tab(two.id).innerText(), /等待/);
  await page.locator("#openBoard").click();
  await page.locator("#boardRows button").filter({hasText:"远端数据盘未挂载"}).waitFor();
  assert.equal(await page.locator("#boardRows button").count(),2);
  assert.equal(await page.locator('[data-filter="attention"]').getAttribute("aria-pressed"),"true");
  await page.locator('[data-filter="live"]').click();
  assert.equal(await page.locator("#boardRows button").count(),4);
  await shot("agent-board");
  await page.locator('[data-filter="attention"]').click();
  assert.equal(await page.locator("#boardRows button").count(),2);
  await page.locator("#boardSearch").fill("远端数据盘");
  await page.locator("#boardRows button").click();
  await page.locator("#hostTitle").filter({hasText:"demo-storage"}).waitFor();
  await page.locator("#focusState").filter({hasText:"受阻"}).waitFor();
  await page.locator("#activeSessions button").filter({hasText:"训练基线"}).click();
  await page.locator("#focusCommand").filter({hasText:"make check"}).waitFor();
  const controls = await page.evaluate(() => Array.from(document.querySelectorAll("button,summary")).filter(e => {
    const box = e.getBoundingClientRect();
    return box.bottom > 0 && box.right > 0 && box.top < innerHeight && box.left < innerWidth && e.checkVisibility();
  }).map(e=>e.id || e.parentElement.id || e.tagName));
  console.log("Visible controls",controls.length,controls.join(" "));
  assert.ok(controls.length <= 19, "Keep the default workspace focused");
  await shot("sessions");
  await page.route("**/api/terminal", async route => {
    const response = await route.fetch();
    const data = await response.json();
    for (const s of data.sessions) if (s.id === one.id) s.cwd = "/tmp";
    await route.fulfill({response, json:data});
  });
  await page.route("**/api/terminal/files", route => {
    const req = route.request().postDataJSON();
    assert.equal(req.session, one.id);
    return route.fulfill({json:req.kind === "list" ? {entries:[{name:"结果.csv",kind:"file"}]} : {text:"sample"}});
  });
  await page.click("#sessionMenu summary");
  await page.click("#toggleFiles");
  await page.click('#termFiles [data-tree] button');
  await page.locator("#termFiles pre").filter({hasText:"sample"}).waitFor();
  await page.click("#termFiles [data-download]");
  assert.equal(await page.inputValue("#remote"), "/tmp/结果.csv");
  assert.equal(await page.inputValue("#downloadName"), "结果.csv");
  await page.click("#closeTransfer");
  await page.click("#sessionMenu summary");
  await page.click("#toggleFiles");
  await page.unroute("**/api/terminal");
  await page.unroute("**/api/terminal/files");
  assert.equal(await page.locator("#activeSessions button").count(), 1);
  await page.click("#hostTools summary");
  assert.ok(await page.locator("#singleMode").isVisible());
  await page.keyboard.press("Escape");
  assert.ok(await page.locator("#singleMode").isHidden());
  async function clickTool(id) {
    const action = page.locator("#" + id);
    const menu = action.locator("xpath=ancestor::details[not(@open)]");
    if (await menu.count()) await menu.locator("summary").click();
    await action.click();
  }
  await clickTool("themeToggle");
  await shot("light");
  await page.reload();
  await tab(one.id).waitFor();
  assert.equal(await page.locator("html").getAttribute("data-theme"), "light");
  await clickTool("themeToggle");
  await page.keyboard.press("Meta+k");
  await page.locator("#switcher[open]").waitFor();
  await page.keyboard.press("Escape");
  await page.click("#recent > summary");
  await page.locator("#recentList button").first().click();
  await page.locator("#audit[open]").waitFor();
  await page.locator("#closeAudit").click();
  await page.click("#recent > summary");
  await page.locator("#openSwitch").click();
  await page.locator("#switchSearch").fill("环境检查");
  await page.keyboard.press("Enter");
  await page.locator("#hostTitle").filter({hasText:"demo-storage"}).waitFor();
  await page.locator("#activeSessions button").filter({hasText:"训练基线"}).click();
  await tab(one.id).waitFor();
  assert.equal(await active(), one.id);
  for (const [button, modal] of [["renameHost","hostDialog"],["openLogin","localLogin"],["openRisk","riskAuditSettings"],["openTransfer","transferDialog"],["editConfig","connectionConfig"]]) {
    await clickTool(button);
    await page.locator("#" + modal + "[open]").waitFor();
    await page.keyboard.press("Escape");
  }
  await page.click("#editConfig");
  await page.click("#editRoutes");
  assert.ok(await page.locator("#globalRouteBox").isHidden());
  await page.locator("#addProxy").click();
  await page.locator("#proxyName").fill("公司代理");
  await page.locator("#proxyAddress").fill("proxy.example.com");
  await page.locator("#proxyPort").fill("8080");
  await shot("proxy-editor");
  await page.locator("#saveProxy").click();
  await page.locator("#routeNote").filter({hasText:"代理已添加"}).waitFor();
  await page.locator("#saveRoute").click();
  await page.locator("#routeNote").filter({hasText:"已保存"}).waitFor();
  await shot("routes");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await page.locator("#routeBadge").filter({hasText:"公司代理"}).waitFor();
  assert.equal(await page.locator("#sessionRoute").innerText(),"SSH 配置");
  await page.locator("#editConfig").click();
  await page.locator("#editRoutes").click();
  await page.waitForSelector("#saveRoute:enabled");
  await page.locator("#hostRoute").selectOption("direct");
  await page.locator("#saveRoute").click();
  await page.locator("#routeBadge").filter({hasText:"直连"}).waitFor({state:"attached"});
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await clickTool("openRoutes");
  assert.ok(await page.locator("#hostRouteBox").isHidden());
  assert.ok(await page.locator("#globalRouteBox").isVisible());
  page.once("dialog", d => d.accept());
  await page.locator("#proxyList .danger").click();
  await page.locator("#proxyList .proxy-item").waitFor({state:"hidden"});
  await page.keyboard.press("Escape");
  await clickTool("renameSession");
  await page.locator("#sessionName").fill("训练基线 · 验证");
  await page.locator("#saveSession").click();
  await tab(one.id).filter({ hasText: "训练基线 · 验证" }).waitFor();
  await page.locator("#expandTerminal").click();
  assert.equal(await page.locator("#liveFrame").evaluate(el => el.clientHeight > window.innerHeight - 5), true);
  await page.keyboard.press("Escape");
  page.once("dialog", d => d.dismiss());
  await ctrl.click();
  await page.getByText("只读旁观", { exact:true }).waitFor();
  page.once("dialog", d => d.accept());
  await ctrl.click();
  await page.getByText("归还控制权", { exact: true }).waitFor();
  await page.keyboard.type("human-input");
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => document.querySelector("#persistentScreen .xterm-rows").textContent.includes("Received human-input"));
  await assert.rejects(cli("a", "", "terminal", "exec", one.id, "blocked"), /接管/);
  await tab(two.id).click();
  await page.getByText("只读旁观", { exact: true }).waitFor();
  await cli("a", "", "terminal", "exec", one.id, "after-switch");
  await open("d", "对照实验");
  await page.getByText("对照实验", { exact: true }).first().waitFor();
  assert.equal(await active(), two.id);
  await page.reload();
  await tab(two.id).waitFor();
  assert.equal(await active(), two.id);
  assert.match(await tab(one.id).innerText(), /训练基线 · 验证/);
  await page.locator("#terminalConnect").click();
  await page.getByText("可输入", { exact: true }).waitFor();
  const manual = await active();
  assert.ok(manual && manual !== two.id);
  await clickTool("terminalDisconnect");
  await page.locator("#cancelDisconnect").click();
  assert.equal(await active(), manual);
  await clickTool("terminalDisconnect");
  await page.locator("#confirmDisconnect").click();
  await page.locator("#terminalStatus").filter({ hasText: "已结束" }).waitFor();
  await tab(one.id).click();
  await clickTool("sessionAudit");
  await page.locator("#history").filter({ hasText: "接管终端输入" }).waitFor();
  assert.match(await page.locator("#meta").innerText(), /训练基线 · 验证/);
  assert.equal(await page.locator("#search").inputValue(), one.id);
  await shot("audit");
  await page.locator("#clearSearch").click();
  await page.locator("#log button").nth(1).waitFor();
  await page.locator("#closeAudit").click();
  await clickTool("singleMode");
  await open("e", "新会话");
  await page.waitForTimeout(900);
  assert.equal(await page.locator("#singlePanel").isVisible(), true);
  await page.locator("#review").check();
  await page.locator("#cmd").fill("echo test-review");
  await page.locator("#send").click();
  await page.locator("#approve").click();
  await page.locator("#output").filter({hasText: "test-review"}).waitFor();
  await page.locator("#closeAudit").click();
  await clickTool("openTransfer");
  await page.locator("#kind").selectOption("download");
  assert.equal(await page.locator("#local").isVisible(), false);
  await page.locator("#remote").fill("/tmp/test-file");
  assert.equal(await page.inputValue("#downloadName"), "test-file");
  assert.equal(await page.inputValue("#downloadDirectory"), "~/Downloads");
  await page.route("**/api/download-directory", route => route.fulfill({ json: {directory:dir} }));
  await page.click("#browseDirectory");
  await page.waitForFunction(value => document.getElementById("downloadDirectory").value === value, dir);
  await page.locator("#transferReview").check();
  const transfer = page.locator('#transferForm button[type="submit"]');
  await transfer.click();
  await page.locator("#meta").filter({hasText:"下载 /tmp/test-file"}).waitFor();
  await page.locator("#cancel").click();
  await page.locator("#meta").filter({hasText:"已取消"}).waitFor();
  await page.locator("#closeAudit").click();
  await clickTool("openTransfer");
  await page.uncheck("#transferReview");
  await page.fill("#remote", "/tmp/数据.csv");
  await page.fill("#downloadName", "本地 数据.csv");
  await page.fill("#remote", "/tmp/报告.csv");
  assert.equal(await page.inputValue("#downloadName"), "本地 数据.csv");
  await shot("download");
  const file = path.join(dir, "本地 数据.csv");
  await fs.writeFile(file, "previous");
  await page.selectOption("#downloadConflict", "ask");
  page.once("dialog", dialog => dialog.dismiss());
  await transfer.click();
  await page.waitForSelector('#transferForm button[type="submit"]:enabled');
  assert.equal(await fs.readFile(file, "utf8"), "previous");
  await page.selectOption("#downloadConflict", "rename");
  await transfer.click();
  await page.waitForSelector("#revealDownload:visible");
  const renamed = path.join(dir, "本地 数据 (1).csv");
  assert.equal(await fs.readFile(renamed, "utf8"), "sample");
  assert.ok((await page.innerText("#meta")).includes(renamed));
  await page.evaluate(() => { navigator.clipboard.writeText = async value => { window.copied = value; }; });
  await page.click("#copyDownload");
  assert.equal(await page.evaluate(() => window.copied), renamed);
  await fs.unlink(renamed);
  await page.click("#revealDownload");
  await page.locator("#fileNotice").filter({hasText:"文件已移动或删除"}).waitFor();
  await page.click("#closeAudit");
  await page.locator('#hosts [data-host="demo-storage"]').click();
  await clickTool("openTransfer");
  await page.selectOption("#kind", "download");
  assert.equal(await page.inputValue("#downloadDirectory"), "~/Downloads");
  await page.click("#closeTransfer");
  await page.locator("#persistentMode").click();
  await page.getByText("环境检查", { exact: true }).first().waitFor();
  await page.click("#sessionMenu summary");
  assert.equal(await page.locator("#sessionId").innerText(), "#" + cloud.id.slice(0,8));
  await page.click("#sessionMenu summary");
  assert.equal(await tab(one.id).count(), 0);
  await page.locator('#hosts [data-host="demo-compute"]').click();
  await tab(one.id).click();
  await clickTool("openTransfer");
  await page.selectOption("#kind", "download");
  assert.equal(await page.inputValue("#downloadDirectory"), dir);
  await page.click("#closeTransfer");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(500);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
  await shot("mobile");
  await page.locator("#openBoard").click();
  assert.ok(await page.locator("#agentBoard").evaluate(el => el.scrollWidth <= el.clientWidth));
  await shot("board-mobile");
  await page.keyboard.press("Escape");
  await page.click("#editConfig");
  await page.click("#editRoutes");
  assert.ok(await page.locator("#globalRouteBox").isHidden());
  await page.locator("#addProxy").click();
  for (const id of ["routesDialog","proxyEditor"]) assert.ok(await page.locator("#" + id).evaluate(el => el.scrollWidth <= el.clientWidth));
  await shot("proxy-mobile");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await page.locator("#navToggle").click();
  await page.locator('#hosts [data-host="demo-storage"]').click();
  await page.locator("#hostTitle").filter({hasText:"demo-storage"}).waitFor();
  assert.equal(await page.locator("#sidebar").isVisible(), false);
  await page.setViewportSize({ width: 1250, height: 800 });
  await page.locator("#addHost").click();
  await page.locator("#newHost").fill("new-server");
  await page.locator("#hostForm button").click();
  await page.locator("#emptyState").waitFor();
  assert.equal(await page.locator("#sessionTabs button").count(), 0);
  assert.ok(await page.locator("#terminalConnect").isHidden());
  await shot("empty");
  await page.locator("#emptyConnect").click();
  await page.getByText("可输入", { exact: true }).waitFor();
  await clickTool("sessionAudit");
  await page.setViewportSize({width: 360,height: 760});
  await page.locator("#history").filter({ hasText: "接管终端输入" }).waitFor();
  assert.ok(await page.locator("#audit").evaluate(el => el.scrollWidth <= el.clientWidth));
  // The service loads routes at startup, while HTML and JS are served from disk.
  // An old daemon must still render the terminal until the user can restart it.
  const legacy = await context.newPage();
  legacy.on("pageerror", error => errors.push(error.message));
  await legacy.route("**/api/terminal", async route => {
    const response = await route.fetch();
    const data = await response.json();
    delete data.agentTasks;
    await route.fulfill({response,json:data});
  });
  await legacy.goto(origin + "/?host=" + host);
  await legacy.locator("#sessionTabs button").first().waitFor({timeout:4000});
  await legacy.locator("#openBoard").click();
  await legacy.locator("#error").filter({hasText:"旧版本"}).waitFor({timeout:4000});
  await legacy.close();
  assert.deepEqual(errors, []);
  console.log("PASS: Agent task board, step history, focus, attention filter, themes, quick switch, sidebar, dialogs, observation, takeover, typing, return on switch, tab stability, refresh, manual shell, disconnect confirmation, audit, custom downloads, mode & host isolation, mobile");
} finally {
  await browser?.close();
  if (service?.exitCode === null) {
    service.kill();
    await once(service, "exit");
  }
  await fs.rm(dir, { recursive: true, force: true });
}
