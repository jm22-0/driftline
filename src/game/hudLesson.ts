import { keyName, keyOf } from '../core/keyBindings';
import type { Coach } from './firstDrive';
import { element } from './hudDom';
import { LESSONS, type LessonKind, type Remark, type School } from './school';
import { PIT, SCHOOL } from './tuning';

const TITLE: Readonly<Record<LessonKind, string>> = {
  launch: 'Pull away',
  braking: 'Brake in time',
  line: 'Take the racing line',
  pit: 'Make a pit stop',
  done: 'You are ready to race',
};

const REMARK: Readonly<Record<Exclude<Remark, null>, string>> = {
  good: 'Well done.',
  fast: 'Too fast. Start braking as soon as the line turns red.',
  wide: 'You left the track. Slow down before you turn in.',
  loose: 'Too far from the line. Start wide, cut close to the inside, then let the car run wide again.',
};

function text(lesson: LessonKind): string {
  const key = (action: Parameters<typeof keyOf>[0]): string => keyName(keyOf(action));
  switch (lesson) {
    case 'launch':
      return `Hold ${key('throttle')} or the right trigger and reach ${Math.round(SCHOOL.launch * 3.6)} km/h. Steer with ${key('steerLeft')} and ${key('steerRight')} or the left stick.`;
    case 'braking':
      return `The line on the road turns red where you are too fast. Brake with ${key('reverse')} or the left trigger until it is blue, then turn. Get through ${SCHOOL.bends} corners.`;
    case 'line':
      return `Keep the car on the line through ${SCHOOL.bends} corners: wide on the way in, close to the inside in the middle, wide on the way out.`;
    case 'pit':
      return `Turn into the pit lane, marked P on the map. Your car holds ${Math.round(PIT.speedLimit * 3.6)} km/h by itself. Stop in the marked box, wait for the crew, then drive out.`;
    case 'done':
      return 'Keep driving as long as you like. Press Esc to choose a race.';
  }
}

/** 教学的那张卡:第几课、要做什么、刚才做得怎么样。 */
export class HudLesson {
  readonly root = element('div', 'hud-lesson');
  private readonly step = element('p', 'hud-lesson-step');
  private readonly title = element('h3', '');
  private readonly body = element('p', 'hud-lesson-text');
  private readonly pips = element('div', 'hud-lesson-pips');
  private shown = -1;

  constructor() {
    this.root.hidden = true;
    this.root.setAttribute('role', 'status');
    this.root.append(this.step, this.title, this.body, this.pips);
  }

  /** 第一圈的提示:没有课时,只有一句话。 */
  say(coach: Coach | null): void {
    this.root.hidden = coach === null;
    this.step.hidden = true;
    this.root.classList.add('is-coach');
    if (coach === null || this.title.textContent === coach.title) return;
    this.title.textContent = coach.title;
    this.body.textContent = coach.text;
  }

  update(school: School | null): void {
    const key = school === null ? -1 : school.step * 100 + school.count * 10 + ['good', 'fast', 'wide', 'loose'].indexOf(school.remark ?? '') + 1;
    if (key === this.shown) return;
    this.shown = key;
    this.root.hidden = school === null;
    if (school === null) return;
    const { lesson, remark, goal, count } = school;
    this.step.textContent = lesson === 'done' ? 'Driving school' : `Lesson ${school.step + 1} of ${LESSONS.length}`;
    this.title.textContent = TITLE[lesson];
    this.body.textContent = remark === null ? text(lesson) : REMARK[remark];
    this.root.className = remark === null ? 'hud-lesson' : `hud-lesson ${remark === 'good' ? 'is-good' : 'is-again'}`;
    this.pips.replaceChildren(...Array.from({ length: goal > 1 ? goal : 0 }, (_, i) => element('span', i < count ? 'is-done' : '')));
  }
}
