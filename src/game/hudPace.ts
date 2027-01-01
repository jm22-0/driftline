import { element } from './hudDom';
import { svg } from './hudGlyphs';
import { type PaceNote, PaceReader } from './paceNotes';
import { PACE_NOTES } from './tuning';

/** 每级弯的箭头头往旁边拐多少度。 */
const BEND = [175, 120, 95, 75, 55, 36, 20] as const;

/** 路书箭头:正中偏上,最近的一个弯最大,后面两个小一号。 */
export class HudPace {
  readonly element = element('div', 'hud-pace');
  private readonly reader: PaceReader;
  private readonly cells: { root: HTMLElement; line: SVGPathElement; shade: SVGPathElement; head: SVGPathElement; grade: HTMLElement; tail: HTMLElement }[] = [];
  private shown = -1;

  constructor(private readonly notes: readonly PaceNote[]) {
    this.reader = new PaceReader(notes);
    for (let i = 0; i < 3; i++) {
      const root = element('div', `hud-pace-note${i === 0 ? ' is-next' : ''}`);
      const art = svg('svg', { viewBox: '-32 -34 64 64', class: 'hud-pace-art' });
      const shade = svg('path', { class: 'hud-pace-shade' });
      const line = svg('path', { class: 'hud-pace-line' });
      const head = svg('path', { class: 'hud-pace-head', d: 'M-6 -9 L10 0 L-6 9 Z' });
      art.append(shade, line, head);
      const grade = element('div', 'hud-pace-grade');
      const tail = element('div', 'hud-pace-tail');
      root.append(art, grade, tail);
      this.cells.push({ root, line, shade, head, grade, tail });
      this.element.append(root);
    }
  }

  update(arc: number, active: boolean): void {
    const first = active ? this.reader.ahead(arc) : this.notes.length;
    const far = (this.notes[first]?.start ?? Infinity) - arc > PACE_NOTES.showAhead;
    const at = far ? this.notes.length : first;
    if (at === this.shown) return;
    this.shown = at;
    this.element.classList.toggle('is-on', at < this.notes.length);
    if (at >= this.notes.length) return;
    this.cells.forEach((cell, i) => {
      const note = this.notes[at + i];
      cell.root.hidden = note === undefined;
      if (note !== undefined) draw(cell, note);
    });
  }
}

function draw(cell: { line: SVGPathElement; shade: SVGPathElement; head: SVGPathElement; grade: HTMLElement; tail: HTMLElement }, note: PaceNote): void {
  const sign = note.right ? 1 : -1;
  const angle = ((BEND[note.grade] ?? 20) * Math.PI) / 180;
  // 一段圆弧,总长不变:拐得越急半径越小。
  const length = 42;
  const r = Math.min(200, length / angle);
  const points: [number, number][] = [[0, 26], [0, 12]];
  for (let i = 1; i <= 12; i++) {
    const a = (angle * i) / 12;
    points.push([sign * r * (1 - Math.cos(a)), 12 - r * Math.sin(a)]);
  }
  const mid = (Math.min(...points.map(([x]) => x)) + Math.max(...points.map(([x]) => x))) / 2;
  const d = points.map(([x, y], i) => `${i === 0 ? 'M' : 'L'}${(x - mid).toFixed(1)} ${y.toFixed(1)}`).join('');
  cell.line.setAttribute('d', d);
  cell.shade.setAttribute('d', d);
  const [x, y] = points.at(-1) as [number, number];
  const heading = sign * angle - Math.PI / 2;
  cell.head.setAttribute('transform', `translate(${(x - mid).toFixed(1)} ${y.toFixed(1)}) rotate(${((heading * 180) / Math.PI).toFixed(1)})`);
  cell.grade.textContent = note.grade === 0 ? 'Hairpin' : String(note.grade);
  cell.tail.textContent = [note.crest ? 'crest' : '', note.long ? 'long' : '', note.tightens ? 'tightens' : ''].filter((t) => t !== '').join(', ');
}
