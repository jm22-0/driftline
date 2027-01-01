import { describe, expect, it } from 'vitest';
import { loopSeconds, MenuMusic } from '../../src/audio/menuMusic';

describe('菜单音乐', () => {
  it('一圈是整小节,不长不短', () => {
    expect(loopSeconds()).toBeCloseTo(40, 6);
  });

  it('没有声音设备的浏览器里不报错,停两次也没事', () => {
    const listeners = new Map<string, () => void>();
    const target = { addEventListener: (name: string, run: () => void) => listeners.set(name, run), removeEventListener: (name: string) => listeners.delete(name) };
    Object.assign(globalThis, { window: target, document: { ...target, hidden: false } });
    try {
      const music = new MenuMusic();
      listeners.get('pointerdown')?.();
      expect(listeners.has('pointerdown')).toBe(false);
      music.refresh();
      music.stop();
      music.stop();
    } finally {
      Reflect.deleteProperty(globalThis, 'window');
      Reflect.deleteProperty(globalThis, 'document');
    }
  });
});
