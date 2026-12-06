/**
 * 车群探针(B4 之二,HANDOFF 第八十二节)。
 *
 * 用真的 `World`(真发车格、真维修道、真 Course),玩家那台也交给 `RacingPilot`
 * 开,于是场上四辆全是 AI。量两种工况:
 *
 *   - `crowd`:四车跑 N 圈,统计每辆车的撞墙帧(`wallNormalSpeed > 0.6`)
 *     和车间贴身帧(两车中心距 < `CONTACT`)。`--worn` 让所有车从磨光的胎开始。
 *   - `parked`:玩家那台在第 `--park` 米处刹停在赛车线上,其余三辆照常跑;
 *     统计玩家那台被撞的次数(静止时车速一帧跳升 > 2 m/s)。
 *
 * 只做测量,不改默认参数。
 *
 * `World` 会 import 车模 `.glb`,tsx 直接跑不起来,所以借 vitest 的 Vite 管线跑。
 *
 * 用法:
 *   PROBE_SEEDS=42,135,107 PROBE_LAPS=3 PROBE_WORN=1 npm run crowd-probe
 *   PROBE_MODE=parked PROBE_PARK=800 npm run crowd-probe
 */

import process from 'node:process';
import { it } from 'vitest';
import { createInputFrame } from '../src/core/input';
import { Rng } from '../src/core/rng';
import { initPhysics } from '../src/game/physics';
import { RacingPilot } from '../src/game/racingPilot';
import { RACING_AI } from '../src/game/tuning';
import type { Vehicle } from '../src/game/vehicle';
import { World } from '../src/game/world';

const DT = 1 / 60;
const CONTACT = 2.6;

// vitest 吃掉命令行参数,所以参数走环境变量:PROBE_SEEDS=42,135 PROBE_WORN=1 …
function arg(name: string, fallback: string): string {
  return process.env[`PROBE_${name.toUpperCase()}`] ?? fallback;
}

const seeds = arg('seeds', '42,135,107').split(',').map(Number);
const laps = Number(arg('laps', '3'));
const mode = arg('mode', 'crowd');
const worn = arg('worn', '') !== '';
const parkAt = Number(arg('park', '800'));

it('crowd probe', { timeout: 3_600_000 }, async () => {
await initPhysics();

for (const seed of seeds) {
  const world = new World(new Rng(seed), 'race', { skipCountdown: true });
  const track = world.track;
  if (track === null) {
    continue;
  }
  const cars: Vehicle[] = [world.vehicle, ...world.rivals];
  if (worn) {
    for (const car of cars) {
      car.condition.tireWear = 1;
    }
  }
  const pilot = new RacingPilot(track, RACING_AI.defaultAggression + RACING_AI.aggressionSpread);
  const input = createInputFrame();
  const others = world.rivals;

  const wall = cars.map(() => 0);
  let contacts = 0;
  let rams = 0;
  let ramSpeed = 0;
  let travelled = 0;
  let prevArc = world.vehicle.arc;
  let prevSpeed = 0;
  let parked = false;
  const limit = Math.round((laps * track.totalLength) / 20 / DT) + 60 * 60;

  for (let f = 0; f < limit; f++) {
    if (mode === 'parked' && travelled >= parkAt) {
      parked = true;
    }
    if (parked) {
      input.throttle = 0;
      input.steer = 0;
      input.airBrake = 1;
      input.reverse = 0;
    } else {
      pilot.drive(world.vehicle, input, others);
    }
    world.update(input, DT);

    let d = world.vehicle.arc - prevArc;
    if (d < -track.totalLength / 2) d += track.totalLength;
    else if (d > track.totalLength / 2) d -= track.totalLength;
    travelled += d;
    prevArc = world.vehicle.arc;

    for (let i = 0; i < cars.length; i++) {
      const a = cars[i] as Vehicle;
      if (a.wallNormalSpeed > 0.6) wall[i] = (wall[i] ?? 0) + 1;
      for (let j = i + 1; j < cars.length; j++) {
        const b = cars[j] as Vehicle;
        if (a.position.distanceTo(b.position) < CONTACT) {
          contacts++;
          if (process.env.PROBE_TRACE && contacts % 500 === 1) {
            process.stdout.write(`  contact f${f} ${i}-${j} lat ${a.lateral.toFixed(2)}/${b.lateral.toFixed(2)} v ${a.groundSpeed.toFixed(1)}/${b.groundSpeed.toFixed(1)} arc ${a.arc.toFixed(0)}\n`);
          }
        }
      }
    }
    const speed = world.vehicle.groundSpeed;
    if (parked && prevSpeed < 3 && speed - prevSpeed > 2) {
      rams++;
      for (const r of world.rivals) {
        if (r.position.distanceTo(world.vehicle.position) < 6) ramSpeed = Math.max(ramSpeed, r.groundSpeed);
      }
      if (process.env.PROBE_TRACE) {
        for (const r of world.rivals) {
          const d = r.position.distanceTo(world.vehicle.position);
          if (d < 6) process.stdout.write(`  ram f${f} rival lat ${r.lateral.toFixed(2)} v ${r.groundSpeed.toFixed(1)} parked lat ${world.vehicle.lateral.toFixed(2)} arc ${world.vehicle.arc.toFixed(0)} d ${d.toFixed(1)}\n`);
        }
      }
    }
    prevSpeed = speed;

    if (mode === 'crowd' && travelled >= laps * track.totalLength) break;
  }
  const sum = wall.reduce((s, w) => s + w, 0);
  process.stdout.write(
    `seed ${seed} ${mode}${worn ? ' worn' : ''}: wall ${sum} [${wall.join(' ')}]  contact ${contacts}` +
      (mode === 'parked' ? `  rams ${rams} (max ${(ramSpeed * 3.6).toFixed(0)} km/h)` : '') +
      '\n',
  );
}
});
