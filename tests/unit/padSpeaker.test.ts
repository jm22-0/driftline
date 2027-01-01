import { describe, expect, it } from 'vitest';
import { padOutput, padSpeakerSupported } from '../../src/audio/padSpeaker';

const device = (kind: string, label: string, deviceId: string): { kind: string; label: string; deviceId: string } => ({ kind, label, deviceId });

describe('手柄的喇叭', () => {
  it('只认手柄那个音箱,不认同名的麦克风和「默认」那一条', () => {
    const list = [
      device('audioinput', 'DualSense Wireless Controller', 'mic'),
      device('audiooutput', 'Default - DualSense Wireless Controller', 'default'),
      device('audiooutput', 'MacBook Pro Speakers', 'mac'),
      device('audiooutput', 'DualSense Wireless Controller', 'pad'),
    ];
    expect(padOutput(list)).toBe('pad');
    expect(padOutput(list.slice(0, 3))).toBeNull();
    expect(padOutput([device('audiooutput', '', 'x')])).toBeNull();
  });

  it('没有浏览器就是不支持', () => expect(padSpeakerSupported()).toBe(false));
});
