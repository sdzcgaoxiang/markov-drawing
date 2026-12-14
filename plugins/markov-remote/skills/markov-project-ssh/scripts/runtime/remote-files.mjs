import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { shellQuote } from './shell-session.mjs';

const run = promisify(execFile);
const reader = `import os, sys, json, stat, base64, itertools
kind, encoded = sys.argv[1:]
p = base64.b64decode(encoded).decode('utf-8')
if kind == 'list':
    with os.scandir(p) as directory:
        rows = list(itertools.islice(directory, 501))
        items = [{"name": e.name, "kind": "dir" if e.is_dir(follow_symlinks=False) else "file" if e.is_file(follow_symlinks=False) else "other"} for e in rows[:500]]
    result = {"entries": sorted(items, key=lambda e: (e["kind"] != "dir", e["name"])), "limited": len(rows) > 500}
else:
    fd = os.open(p, os.O_RDONLY | os.O_NONBLOCK | os.O_NOFOLLOW)
    with os.fdopen(fd, 'rb') as f:
        if not stat.S_ISREG(os.fstat(fd).st_mode): raise ValueError("仅支持普通文本文件")
        data = f.read(65537)
    if b'\\x00' in data: raise ValueError("二进制文件无法预览")
    import codecs
    result = {"text": codecs.getincrementaldecoder('utf-8')().decode(data[:65536], final=len(data)<=65536), "limited": len(data)>65536}
print(json.dumps(result))`;

export async function readFiles(host, connection, kind, path) {
  if (!['list','preview'].includes(kind) || typeof path !== 'string' || !path.startsWith('/') || /[\0\r\n]/.test(path)) throw Error('无效的文件请求');
  const command = 'python3 -c ' + shellQuote(reader) + ' ' + kind + ' ' + Buffer.from(path).toString('base64');
  try {
    const {stdout} = await run('ssh', [...connection.opts, host, command], {env:connection.env,timeout:12000,maxBuffer:2*1024*1024,windowsHide:true});
    return JSON.parse(stdout);
  } catch (error) {
    throw Error(error.stderr?.trim().split('\n').at(-1) || '读取失败，请检查 SSH 连接、权限和远端 Python 3');
  }
}
