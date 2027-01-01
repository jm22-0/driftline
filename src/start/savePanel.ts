import { type Career, favouriteCar, loadCareer } from '../game/career';
import { CLOUD, CloudSave, type SyncResult, tidy } from '../game/cloudSave';
import { CURATED_TRACKS } from '../game/curatedTracks';
import { CAR_MODELS } from '../game/garage';
import { element } from '../game/hudDom';
import { packCode, unpackCode } from '../game/saveCode';
import { exportSave, type ImportFailure, importSave, type ImportResult } from '../game/saveFile';

const WHY: Record<ImportFailure, string> = {
  'not-json': 'That save is damaged or incomplete. Copy the whole code and try again.',
  'not-driftline': 'That is not a DRIFTLINE save.',
  'too-new': 'That save comes from a newer version. Reload the page to update the game, then try again.',
  'too-big': 'That save is too large.',
  'write-failed': 'This browser has no room for the save. Nothing was changed.',
};

const SYNCED: Record<SyncResult, string> = {
  same: 'Online save is up to date.',
  uploaded: 'Saved online.',
  downloaded: 'Loading your online save.',
  conflict: 'This computer and the online save have both changed.',
  missing: 'No online save with that code. Check it for typing mistakes.',
  offline: 'Could not reach the online save. Your progress is still saved on this computer.',
  'too-big': 'This save is too large to store online.',
};

function button(text: string, onClick: () => void): HTMLButtonElement {
  const node = element('button', 'save-button', text);
  node.type = 'button';
  node.addEventListener('click', onClick);
  return node;
}

/** 生涯数据和存档。用浏览器自己的 `<dialog>`:焦点、Esc、背后变灰都现成。 */
export class SavePanel {
  readonly root = element('dialog', 'save');
  private readonly stats = element('dl', 'save-stats');
  private readonly box = element('textarea', 'save-code');
  private readonly note = element('p', 'save-note');
  private readonly online = element('div', 'save-online');
  private readonly cloud = CLOUD === null ? null : new CloudSave(window.localStorage, CLOUD);
  /** 等着确认的那一步:导入会盖掉现在的进度。 */
  private armed: string | null = null;

  constructor() {
    this.root.setAttribute('aria-labelledby', 'save-title');
    const title = element('h2', '', 'Career and saves');
    title.id = 'save-title';
    const close = button('Close', () => this.root.close());
    this.box.rows = 4;
    this.box.spellcheck = false;
    this.box.setAttribute('aria-label', 'Save code');
    this.box.placeholder = 'Paste a save code here';
    this.box.addEventListener('input', () => this.say(''));
    this.note.setAttribute('role', 'status');

    const file = element('input', '');
    file.type = 'file';
    file.accept = '.json,application/json';
    file.hidden = true;
    file.addEventListener('change', () => {
      const picked = file.files?.[0];
      file.value = '';
      if (picked !== undefined) void picked.text().then((text) => this.load('file', 'Choose the file again to confirm.', async () => importSave(text, window.localStorage)));
    });
    const row = element('div', 'save-row');
    row.append(
      button('Copy my save code', () => void this.copy()),
      button('Load this code', () => void this.load(this.box.value, 'Press again to confirm.', () => unpackCode(this.box.value, window.localStorage))),
      button('Download as a file', () => this.download()),
      button('Load a file', () => file.click()),
      file,
    );
    this.root.append(
      title,
      this.stats,
      element('h3', '', 'Move to another computer'),
      element('p', '', 'A save code holds your records, season, career and garage. It works without an account or internet connection. Only the file also carries the ghosts of your best laps.'),
      this.box,
      row,
      this.online,
      this.note,
      close,
    );
    // 点到对话框外面也算关。
    this.root.addEventListener('click', (event) => {
      if (event.target === this.root) this.root.close();
    });
  }

  open(): void {
    this.fill(loadCareer());
    this.fillOnline();
    this.say('');
    this.box.value = '';
    this.root.showModal();
  }

  /** 打开游戏时悄悄对一次。返回 true 就是换成了线上那份,要重新载入。 */
  async syncQuietly(): Promise<boolean> {
    if (this.cloud?.code == null) return false;
    const result = await this.cloud.sync();
    if (result === 'conflict') {
      this.open();
      this.answer('conflict');
    }
    return result === 'downloaded';
  }

  private fill(career: Career): void {
    const hours = Math.floor(career.seconds / 3600);
    const favourite = favouriteCar(career);
    const best = CURATED_TRACKS.filter(({ seed }) => (career.circuits[String(seed)]?.wins ?? 0) > 0).length;
    const rows: readonly (readonly [string, string])[] = [
      ['Races', String(career.races)],
      ['Wins', String(career.wins)],
      ['Podiums', String(career.podiums)],
      ['Championships', String(career.titles)],
      ['Circuits won', `${best} of ${CURATED_TRACKS.length}`],
      ['Distance', `${Math.round(career.metres / 1000)} km`],
      ['Time driven', hours > 0 ? `${hours} h ${Math.floor((career.seconds % 3600) / 60)} min` : `${Math.floor(career.seconds / 60)} min`],
      ['Favourite car', CAR_MODELS.find(({ id }) => id === favourite)?.name ?? '–'],
    ];
    this.stats.replaceChildren(
      ...rows.map(([name, value]) => {
        const cell = element('div', '');
        cell.append(element('dt', '', name), element('dd', '', value));
        return cell;
      }),
    );
  }

  private fillOnline(): void {
    const { cloud } = this;
    this.online.hidden = cloud === null;
    if (cloud === null) return;
    const { code } = cloud;
    const parts: HTMLElement[] = [element('h3', '', 'Online save')];
    if (code !== null) {
      parts.push(
        element('p', '', 'Enter this code on another computer to continue there. Anyone who has it can change your save, and it cannot be recovered if you lose it.'),
        element('p', 'save-short', code),
      );
      const row = element('div', 'save-row');
      row.append(
        button('Sync now', () => void this.run(() => cloud.sync())),
        button('Stop syncing here', () => {
          cloud.forget();
          this.fillOnline();
          this.say('This computer no longer syncs. The online save is still there.');
        }),
      );
      parts.push(row);
    } else {
      const input = element('input', 'save-short');
      input.type = 'text';
      input.setAttribute('aria-label', 'Online save code');
      input.placeholder = 'XXXXX-XXXXX-XXXXX-XXXXX';
      input.autocomplete = 'off';
      const row = element('div', 'save-row');
      row.append(
        button('Save online', () => void this.run(() => cloud.start())),
        button('Continue from a code', () => {
          const typed = tidy(input.value);
          if (typed === null) return this.say('An online code has 20 letters and digits.');
          if (!this.sure(`join ${typed}`, 'This replaces the progress on this computer. Press again to confirm.')) return;
          void this.run(() => cloud.join(typed));
        }),
      );
      parts.push(element('p', '', 'Keeps your progress on a server under a random code. No account or email needed.'), input, row);
    }
    this.online.replaceChildren(...parts);
  }

  private async run(job: () => Promise<SyncResult>): Promise<void> {
    this.say('Connecting');
    const result = await job();
    this.fillOnline();
    this.answer(result);
  }

  private answer(result: SyncResult): void {
    this.say(SYNCED[result]);
    if (result === 'downloaded') window.location.reload();
    if (result !== 'conflict' || this.cloud === null) return;
    const { cloud } = this;
    const row = element('div', 'save-row');
    row.append(button('Keep this computer', () => void this.run(() => cloud.sync('mine'))), button('Use the online save', () => void this.run(() => cloud.sync('theirs'))));
    this.note.append(row);
  }

  private async copy(): Promise<void> {
    const code = await packCode(window.localStorage);
    this.box.value = code;
    try {
      await navigator.clipboard.writeText(code);
      this.say('Save code copied. Paste it somewhere safe, such as a message to yourself.');
    } catch {
      this.box.select();
      this.say('Select the code above and copy it.');
    }
  }

  private download(): void {
    const url = URL.createObjectURL(new Blob([exportSave(window.localStorage)], { type: 'application/json' }));
    const link = element('a', '');
    link.href = url;
    link.download = 'driftline-save.json';
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
  }

  private async load(key: string, again: string, job: () => Promise<ImportResult>): Promise<void> {
    if (key.trim() === '') return this.say('Paste a save code first.');
    if (!this.sure(key, `This replaces the progress on this computer. ${again}`)) return;
    const result = await job();
    if (!result.ok) return this.say(WHY[result.reason]);
    this.say('Save loaded.');
    window.location.reload();
  }

  private sure(key: string, ask: string): boolean {
    if (this.armed === key) {
      this.armed = null;
      return true;
    }
    this.say(ask);
    this.armed = key;
    return false;
  }

  private say(text: string): void {
    this.armed = null;
    this.note.textContent = text;
  }
}
