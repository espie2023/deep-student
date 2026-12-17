import { afterEach, describe, expect, it, vi } from 'vitest';
import { WindowPointerEngine } from '../pointerEngine';
import type { Frame } from '../types';

function makePointerEvent(
  type: string,
  init: Partial<PointerEventInit> & { pointerId?: number; buttons?: number; clientX?: number; clientY?: number },
): PointerEvent {
  const ev = new Event(type, { bubbles: true, cancelable: true }) as PointerEvent;
  Object.defineProperties(ev, {
    pointerId: { value: init.pointerId ?? 1 },
    pointerType: { value: init.pointerType ?? 'mouse' },
    button: { value: init.button ?? 0 },
    buttons: { value: init.buttons ?? 0 },
    clientX: { value: init.clientX ?? 0 },
    clientY: { value: init.clientY ?? 0 },
    shiftKey: { value: init.shiftKey ?? false },
    altKey: { value: init.altKey ?? false },
  });
  return ev;
}

describe('WindowPointerEngine — fast release & lostpointercapture', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  function setup(initial: Frame = { x: 193, y: 0, w: 880, h: 518 }) {
    let frame = { ...initial };
    const onFrameChange = vi.fn((next: Frame) => {
      frame = { ...next };
    });
    const onSnapZoneChange = vi.fn();
    const onCommit = vi.fn((final: Frame) => {
      frame = { ...final };
    });
    const onMoveDismissed = vi.fn();
    const target = document.createElement('div');
    target.setPointerCapture = vi.fn();
    target.releasePointerCapture = vi.fn();
    document.body.appendChild(target);

    const engine = new WindowPointerEngine({
      getFrame: () => frame,
      getDesktopSize: () => ({ w: 1470, h: 676 }),
      getMinSize: () => ({ w: 320, h: 240 }),
      getCallbacks: () => ({ onFrameChange, onSnapZoneChange, onCommit }),
      onMoveDismissed,
    });
    return {
      engine,
      target,
      onFrameChange,
      onCommit,
      onMoveDismissed,
      cleanup: () => {
        engine.dispose();
        target.remove();
      },
    };
  }

  it('commits instead of rolling back when lostpointercapture(buttons=0) fires before pointerup (macOS Chromium fast release)', () => {
    const ctx = setup();
    try {
      ctx.engine.startMove(makePointerEvent('pointerdown', { clientX: 504, clientY: 64, buttons: 1 }), ctx.target);
      window.dispatchEvent(makePointerEvent('pointermove', { clientX: 920, clientY: 217, buttons: 1 }));
      // Chromium dispatches lostpointercapture with buttons=0 ~10ms before pointerup
      ctx.target.dispatchEvent(makePointerEvent('lostpointercapture', { clientX: 927, clientY: 219, buttons: 0 }));
      window.dispatchEvent(makePointerEvent('pointerup', { clientX: 927, clientY: 219, buttons: 0 }));

      expect(ctx.onCommit).toHaveBeenCalledTimes(1);
      expect(ctx.onCommit).toHaveBeenCalledWith(
        { x: 193 + (927 - 504), y: 0 + (219 - 64), w: 880, h: 518 },
        null,
      );
    } finally {
      ctx.cleanup();
    }
  });

  it('still cancels back to startFrame when lostpointercapture fires while primary button is still pressed', () => {
    const ctx = setup();
    try {
      ctx.engine.startMove(makePointerEvent('pointerdown', { clientX: 500, clientY: 60, buttons: 1 }), ctx.target);
      window.dispatchEvent(makePointerEvent('pointermove', { clientX: 700, clientY: 160, buttons: 1 }));
      // Force step via rAF or another move? Trigger lostcapture while buttons=1 after arming:
      // Flush pending move via pointerup? No, let rAF run synchronously in test:
      ctx.target.dispatchEvent(makePointerEvent('lostpointercapture', { clientX: 700, clientY: 160, buttons: 1 }));

      // Never armed before rAF → dismissed without committing moved position
      expect(ctx.onMoveDismissed).toHaveBeenCalledTimes(1);
      expect(ctx.onCommit).not.toHaveBeenCalled();
    } finally {
      ctx.cleanup();
    }
  });

  it('commits final pointerup coordinates even when no trailing pointermove fired', () => {
    const ctx = setup();
    try {
      ctx.engine.startMove(makePointerEvent('pointerdown', { clientX: 200, clientY: 50, buttons: 1 }), ctx.target);
      window.dispatchEvent(makePointerEvent('pointerup', { clientX: 350, clientY: 130, buttons: 0 }));

      expect(ctx.onCommit).toHaveBeenCalledTimes(1);
      expect(ctx.onCommit).toHaveBeenCalledWith({ x: 343, y: 80, w: 880, h: 518 }, null);
    } finally {
      ctx.cleanup();
    }
  });

  it('does not jump to (0,0) when synthetic pointerup omits coordinates', () => {
    const ctx = setup();
    try {
      ctx.engine.startMove(makePointerEvent('pointerdown', { clientX: 200, clientY: 50, buttons: 1 }), ctx.target);
      window.dispatchEvent(makePointerEvent('pointermove', { clientX: 320, clientY: 110, buttons: 1 }));
      window.dispatchEvent(makePointerEvent('pointerup', { clientX: 0, clientY: 0, buttons: 0 }));

      expect(ctx.onCommit).toHaveBeenCalledTimes(1);
      expect(ctx.onCommit).toHaveBeenCalledWith({ x: 313, y: 60, w: 880, h: 518 }, null);
    } finally {
      ctx.cleanup();
    }
  });
});
