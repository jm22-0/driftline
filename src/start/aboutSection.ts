import { downloadAll, offlineStatus } from '../core/offline';
import { element } from '../game/hudDom';

const megabytes = (bytes: number): string => `${Math.round(bytes / 1e6)} MB`;

/** 设置页的最后一段:离线可玩,和许可要求必须随游戏附上的全文(`licences.txt`)。 */
export function aboutSection(line: (name: string, hint: string) => HTMLElement): HTMLElement[] {
  return [element('h3', '', 'Offline'), offline(line), licences()];
}

function offline(line: (name: string, hint: string) => HTMLElement): HTMLElement {
  const row = line('Play without internet', 'Checking');
  const hint = row.querySelector('small') as HTMLElement;
  hint.setAttribute('role', 'status');
  const button = element('button', 'set-option', 'Download');
  button.type = 'button';
  button.hidden = true;
  row.append(button);
  void offlineStatus().then((now) => {
    if (!now.active) hint.textContent = now.supported ? 'Not ready yet. Reload the page and try again.' : 'This browser cannot store the game.';
    else if (now.cachedFiles >= now.totalFiles) hint.textContent = 'The whole game is stored on this computer.';
    else {
      hint.textContent = `${megabytes(now.totalBytes - now.cachedBytes)} left to download`;
      button.hidden = false;
    }
  });
  button.addEventListener('click', () => {
    button.disabled = true;
    downloadAll(({ done, total }) => (hint.textContent = `Downloading, ${Math.floor((done / total) * 100)}%`))
      .then(() => {
        hint.textContent = 'The whole game is stored on this computer.';
        button.hidden = true;
      })
      .catch(() => {
        hint.textContent = 'The download stopped. Check the connection, then choose Download again to continue.';
        button.disabled = false;
      });
  });
  return row;
}

function licences(): HTMLElement {
  const fold = element('details', 'about-licences');
  const text = element('pre', '', 'Loading');
  text.tabIndex = 0;
  fold.append(element('summary', '', 'Licence texts'), text);
  fold.addEventListener('toggle', () => {
    if (!fold.open || text.dataset['loaded'] === '1') return;
    fetch(`${import.meta.env.BASE_URL}licences.txt`)
      .then((answer) => (answer.ok ? answer.text() : Promise.reject(new Error(String(answer.status)))))
      .then((all) => {
        text.textContent = all;
        text.dataset['loaded'] = '1';
      })
      .catch(() => (text.textContent = 'The licence texts could not be loaded. Close this and open it again.'));
  });
  return fold;
}
