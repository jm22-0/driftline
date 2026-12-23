import type { Caption } from '../audio/commentator';
import { element } from './hudDom';
import { CAPTIONS } from './tuning';

const NAMES = { lead: 'George', partner: 'Kate' } as const;

/** 解说字幕:画面下方正中,名字加这句话。句子之间的空当不收,免得一闪一闪。 */
export class Captions {
  private readonly root = element('div', 'captions');
  private readonly name = element('span', 'captions-name');
  private readonly text = element('span', 'captions-text');
  private shown: Caption | null = null;
  private left = 0;

  constructor(parent: HTMLElement) {
    const box = element('p', 'captions-box');
    box.append(this.name, this.text);
    this.root.append(box);
    parent.append(this.root);
  }

  /** `on` 为假(关了字幕、暂停、倒带)时立刻收起来。 */
  update(caption: Caption | null, on: boolean, dt: number): void {
    if (!on) {
      this.shown = null;
      this.left = 0;
    } else if (caption !== null) {
      this.left = CAPTIONS.linger;
      if (caption !== this.shown) {
        this.shown = caption;
        this.name.textContent = NAMES[caption.who];
        this.text.textContent = caption.text;
      }
    } else this.left -= dt;
    this.root.classList.toggle('is-on', this.left > 0);
  }
}
