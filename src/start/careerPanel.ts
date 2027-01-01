import { bonusText, type Campaign, goalText, isOpen, lacksCar, legOf, money, newCampaign, nemesis, passed, rallyRefusal, stageTarget, tierOf, toFinal } from '../game/campaign';
import { CAREER_EVENTS, type CareerEvent, legName, type Tier, TIERS } from '../game/campaignEvents';
import { formatLap } from '../game/hud';
import { element } from '../game/hudDom';
import { CAMPAIGN } from '../game/tuning';
import { ordinal } from './seasonPanel';

interface CareerCallbacks {
  readonly onRace: (event: CareerEvent) => void;
  readonly onRallyCar: () => void;
  readonly onNew: () => void;
}

/** 生涯那一页:左边是这一级的赛事,右边是选中的这一场要什么、给什么,和手上的钱。 */
export class CareerPanel {
  readonly list = element('div', 'career-list');
  readonly root = element('section', 'start-career-card');
  private readonly grades = element('div', 'start-time career-tiers');
  private readonly rows = element('ol', 'career-rows');
  private readonly info = element('div', 'career-info');
  private readonly start = element('button', 'start-race');
  private readonly again = element('button', 'start-season-new', 'Start a new career');
  private campaign: Campaign = newCampaign();
  private tier: Tier = 0;
  private picked: CareerEvent = CAREER_EVENTS[0] as CareerEvent;

  constructor(private readonly callbacks: CareerCallbacks) {
    this.grades.setAttribute('role', 'group');
    this.grades.setAttribute('aria-label', 'Career level');
    TIERS.forEach((name, i) => {
      const button = element('button', '', name);
      button.type = 'button';
      button.addEventListener('click', () => {
        this.tier = i as Tier;
        this.picked = this.suggestion();
        this.draw();
      });
      this.grades.append(button);
    });
    this.list.append(this.grades, this.rows);
    this.start.type = this.again.type = 'button';
    this.start.addEventListener('click', () => this.go());
    // 整段生涯删了就没了:先问一句。
    this.again.addEventListener('click', () => {
      if (this.again.dataset['sure'] === '1') callbacks.onNew();
      else {
        this.again.dataset['sure'] = '1';
        this.again.textContent = 'This deletes your career, cars and money. Start over?';
      }
    });
    this.again.addEventListener('blur', () => this.calm());
    this.root.append(this.info, this.start, this.again);
  }

  show(campaign: Campaign): void {
    this.campaign = campaign;
    this.tier = tierOf(campaign);
    this.picked = this.suggestion();
    this.calm();
    this.draw();
  }

  focus(): void {
    this.start.focus({ preventScroll: true });
  }

  /** 方向键:在能跑的里面上下挑,确认键一直是右边那个。 */
  step(by: number): void {
    const ready = CAREER_EVENTS.filter((e) => e.tier === this.tier && isOpen(this.campaign, e));
    const next = ready[(ready.indexOf(this.picked) + by + ready.length) % ready.length];
    if (next === undefined) return;
    this.picked = next;
    this.draw();
  }

  /** 接下来该跑的:跑到一半的优先,然后是最前面那场没过关、有车能跑的。 */
  private suggestion(): CareerEvent {
    const list = CAREER_EVENTS.filter((e) => e.tier === this.tier);
    const ready = list.filter((e) => isOpen(this.campaign, e));
    return (
      ready.find((e) => e.id === this.campaign.run?.event) ??
      ready.find((e) => !passed(this.campaign, e) && !lacksCar(this.campaign, e)) ??
      ready.at(-1) ??
      (list[0] as CareerEvent)
    );
  }

  private calm(): void {
    delete this.again.dataset['sure'];
    this.again.textContent = 'Start a new career';
  }

  private go(): void {
    const { campaign: c, picked } = this;
    if (!isOpen(c, picked)) return;
    if (!lacksCar(c, picked)) this.callbacks.onRace(picked);
    else if (rallyRefusal(c) === null) this.callbacks.onRallyCar();
  }

  private draw(): void {
    const { campaign: c } = this;
    const now = tierOf(c);
    [...this.grades.children].forEach((button, i) => {
      button.setAttribute('aria-pressed', String(i === this.tier));
      (button as HTMLButtonElement).disabled = i > now;
    });
    const focused = this.rows.contains(document.activeElement);
    this.rows.replaceChildren(
      ...CAREER_EVENTS.filter((e) => e.tier === this.tier).map((event) => {
        const open = isOpen(c, event);
        const row = element('button', 'career-row');
        row.type = 'button';
        row.disabled = !open;
        row.dataset['event'] = event.id;
        row.setAttribute('aria-pressed', String(event === this.picked));
        const done = c.done[event.id];
        const mark = passed(c, event) ? (event.kind === 'rally' ? formatLap(done?.best ?? 0) : ordinal(done?.best ?? 0)) : !open ? 'Locked' : c.run?.event === event.id ? 'In progress' : '';
        row.append(element('span', 'career-name', event.name), element('span', 'career-mark', mark), element('span', 'career-where', where(event)));
        // 点第二下就走。
        row.addEventListener('click', () => {
          if (this.picked === event) this.go();
          else {
            this.picked = event;
            this.draw();
          }
        });
        const item = element('li', '');
        item.append(row);
        return item;
      }),
    );
    if (focused) this.rows.querySelector<HTMLButtonElement>(`[data-event='${this.picked.id}']`)?.focus({ preventScroll: true });
    // 矮窗口里这一列会滚,挑中的得看得见。
    if (this.rows.scrollHeight > this.rows.clientHeight + 1) this.rows.querySelector("[aria-pressed='true']")?.scrollIntoView({ block: 'nearest' });
    this.fill();
  }

  private fill(): void {
    const { campaign: c, picked: event } = this;
    const lines = element('dl', 'career-facts');
    const fact = (name: string, value: string): void => {
      lines.append(element('dt', '', name), element('dd', '', value));
    };
    const leg = legOf(c.run, event);
    if (event.kind === 'rally') {
      const target = stageTarget(event.legs);
      fact('To pass', `Finish within ${formatLap(target * (event.within ?? 1))}`);
      fact('Full prize', `Beat ${formatLap(target)}`);
    } else fact('To pass', goalText(event));
    fact('Top prize', money(event.prize));
    fact('Bonus', `${bonusText(event.bonus)}, ${money(event.prize * CAMPAIGN.bonusShare)}${c.done[event.id]?.bonus === true ? ' (earned)' : ''}`);
    if (leg > 0) fact('Next', `${event.kind === 'rally' ? 'Stage' : 'Round'} ${leg + 1} of ${event.legs.length}, ${legName(event.legs[leg] as CareerEvent['legs'][number])}${event.legs[leg]?.night === true ? ', night' : event.legs[leg]?.rain === true ? ', rain' : ''}`);

    const lacking = lacksCar(c, event);
    const refused = rallyRefusal(c);
    const note = !isOpen(c, event)
      ? event.final === true
        ? `Opens after ${toFinal(c, this.tier)} more ${toFinal(c, this.tier) === 1 ? 'event' : 'events'}`
        : 'Pass an earlier event to open this one'
      : lacking
        ? `This rally needs your own rally car${refused === 'money' ? `. You need ${money(CAMPAIGN.rallyCar - c.money)} more` : ''}`
        : event.loan === true
          ? 'The rally car is lent to you for this event'
          : event.final === true && !passed(c, event)
            ? `${nemesis()} starts from pole. Win this to move up`
            : '';
    this.info.replaceChildren(element('p', 'career-money', money(c.money)), element('h3', '', event.name), element('p', 'career-place', where(event)), lines, element('p', 'career-note', note));
    this.start.textContent = lacking ? `Buy a rally car, ${money(CAMPAIGN.rallyCar)}` : event.kind === 'rally' ? `Drive stage ${leg + 1}` : leg > 0 ? `Go to round ${leg + 1}` : passed(c, event) ? 'Race again for half the prize' : 'Go to the circuit';
    this.start.disabled = !isOpen(c, event) || (lacking && refused !== null);
    this.again.hidden = Object.keys(c.done).length === 0;
  }
}

/** 在哪跑、跑几圈。 */
export function where(event: CareerEvent): string {
  const [first] = event.legs;
  if (first === undefined) return '';
  const laps = `${event.laps} ${event.laps === 1 ? 'lap' : 'laps'}`;
  if (event.kind === 'rally') return event.legs.length === 1 ? `${legName(first)}, gravel stage` : `${event.legs.length} gravel stages${event.legs.some((leg) => leg.night === true) ? ', night' : ''}${event.legs.some((leg) => leg.rain === true) ? ', rain' : ''}`;
  if (event.kind === 'series') return `${event.legs.length} rounds of ${laps}`;
  return `${legName(first)}, ${laps}${first.night === true ? ', night' : ''}`;
}

