export function element<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
  text = '',
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== '') {
    node.textContent = text;
  }
  return node;
}

/** 回放、拍照底部那条里的按钮。`key` 是同一件事的按键,只在有键盘的机器上显示。 */
export function barButton(label: string, key: string, act: () => void): HTMLButtonElement {
  const button = element('button', 'bar-button');
  button.type = 'button';
  button.append(element('b', 'bar-key', key), label);
  button.addEventListener('click', () => {
    // 不留焦点:不然再按空格、回车,键盘处理一次,按钮自己又点一次。
    button.blur();
    act();
  });
  return button;
}
