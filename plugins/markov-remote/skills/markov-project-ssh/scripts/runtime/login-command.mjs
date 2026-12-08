export function loginCommandControl(container) {
  const field = container.querySelector("input");
  const copy = container.querySelector("button");
  const status = container.querySelector("output");

  copy.onclick = async () => {
    const command = field.value;
    try {
      await navigator.clipboard.writeText(command);
      if (field.value === command) status.textContent = "已复制";
    } catch {
      if (field.value !== command) return;
      field.select();
      status.textContent = "请使用系统复制快捷键";
    }
  };

  return (command) => {
    field.value = command || "";
    status.textContent = "";
    container.hidden = !command;
  };
}
