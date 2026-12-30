export function createFileTree(root, api, download, cd) {
  const tree = root.querySelector('[data-tree]');
  const cwd = root.querySelector('[data-cwd]');
  const status = root.querySelector('[data-status]');
  const preview = root.querySelector('pre');
  const actions = root.querySelector('[data-actions]');
  const loads = new WeakMap();
  let session, generation = 0, selection, expanded = new Set();

  function select(path, kind) {
    selection = {path, kind};
    actions.hidden = !session?.cwd;
    actions.querySelector('[data-cd]').hidden = kind !== 'dir';
    actions.querySelector('[data-download]').hidden = kind !== 'file';
    const selected = root.querySelector('[data-selected]');
    selected.textContent = path === session?.cwd ? '当前目录' : path;
    selected.title = path;
    preview.hidden = true;
    status.textContent = '';
  }

  function request(kind, path, automatic = false) {
    return api('terminal/files', {session:session.id, kind, path, automatic});
  }
  async function list(container, path, version, automatic = false) {
    const token = {};
    loads.set(container, token);
    container.textContent = '正在读取…';
    try {
      const data = await request('list', path, automatic);
      if (version !== generation || !container.isConnected || loads.get(container) !== token) return;
      container.replaceChildren();
      for (const item of data.entries) {
        const child = path.replace(/\/$/, '') + '/' + item.name;
        const row = document.createElement('div');
        const button = document.createElement('button');
        const children = document.createElement('div');
        row.append(button, children);
        container.append(row);
        const directory = item.kind === 'dir';
        button.setAttribute("aria-current", String(child === selection?.path));
        const label = () => {
          button.textContent = (directory ? expanded.has(child) ? '▾ ' : '▸ ' : '') + item.name;
          if (directory) button.setAttribute('aria-expanded', String(expanded.has(child)));
        };
        label();
        if (directory && expanded.has(child)) void list(children, child, version, automatic);
        button.onclick = async () => {
          tree.querySelector('[aria-current="true"]')?.setAttribute('aria-current', 'false');
          button.setAttribute('aria-current', 'true');
          select(child, item.kind);
          const selected = selection;
          if (directory) {
            if (expanded.delete(child)) { loads.delete(children); children.replaceChildren(); }
            else { expanded.add(child); void list(children, child, version); }
            label();
          } else if (item.kind === 'file') {
            try {
              const file = await request('preview', child);
              if (selected !== selection) return;
              preview.textContent = file.text || '（空文件）';
              preview.hidden = false;
              status.textContent = file.limited ? '仅预览前 64 KiB' : '';
            } catch (e) { if (selected === selection) status.textContent = e.message; }
          } else status.textContent = '仅支持预览普通文本文件';
        };
      }
      if (!data.entries.length) container.textContent = '（空目录）';
      if (data.limited) container.append('仅显示前 500 项');
    } catch (e) { if (version === generation && loads.get(container) === token) container.textContent = e.message; }
  }
  function refresh(automatic = false) {
    generation++;
    if (session?.cwd) void list(tree, session.cwd, generation, automatic);
  }
  root.querySelector('[data-refresh]').onclick = () => refresh();
  actions.onclick = async event => {
    const selected = selection;
    if (!selected) return;
    try {
      if (event.target.hasAttribute('data-cd')) {
        cd(session.id, selected.path);
      } else if (event.target.hasAttribute('data-download')) {
        download(selected.path);
      } else if (event.target.hasAttribute('data-copy')) {
        await navigator.clipboard.writeText(event.target.dataset.copy === 'name'
          ? selected.path.split('/').pop() || '/' : selected.path);
        status.textContent = '已复制';
      }
    } catch (e) { status.textContent = e.message; }
  };
  return next => {
    if (next?.status !== 'connected') next = null;
    const changed = session?.id !== next?.id || session?.cwd !== next?.cwd;
    const updated = session?.prompt !== next?.prompt;
    session = next;
    if (changed || !next?.cwd) {
      expanded.clear();
      select(next?.cwd || '', 'dir');
      cwd.textContent = next?.cwd || (next ? '等待 Shell 报告目录' : '连接后显示目录');
      tree.replaceChildren();
    }
    if (changed || updated) refresh(true);
  };
}
