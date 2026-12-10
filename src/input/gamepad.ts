import { useEffect, useLayoutEffect, useRef, useState } from 'react';

export type GamepadAction =
  | 'next'
  | 'previous'
  | 'select'
  | 'back'
  | 'start'
  | 'inventory';

const DEAD_ZONE = 0.55;
const RELEASE_ZONE = 0.35;
const REPEAT_DELAY = 350;
const REPEAT_INTERVAL = 130;

export function useGamepad(
  onAction: (action: GamepadAction) => void,
  allowRepeat = true,
  onVerticalScroll?: (delta: number) => boolean
) {
  const callback = useRef(onAction);
  const repeatEnabled = useRef(allowRepeat);
  const scrollCallback = useRef(onVerticalScroll);
  const [connected, setConnected] = useState(false);

  useLayoutEffect(() => {
    callback.current = onAction;
    repeatEnabled.current = allowRepeat;
    scrollCallback.current = onVerticalScroll;
  }, [onAction, allowRepeat, onVerticalScroll]);

  useEffect(() => {
    let frame = 0;
    let controllerIndex: number | null = null;
    let armed = false;
    let previousSelect = false;
    let previousBack = false;
    let previousStart = false;
    let previousInventory = false;
    let direction = 0;
    let stick = 0;
    let repeatAt = 0;
    let lastFrame = 0;

    function reset() {
      armed = false;
      previousSelect = false;
      previousBack = false;
      previousStart = false;
      previousInventory = false;
      direction = 0;
      stick = 0;
      repeatAt = 0;
      lastFrame = 0;
    }

    function poll(now: number) {
      frame = requestAnimationFrame(poll);

      const elapsed = lastFrame
        ? Math.min(now - lastFrame, 50)
        : 0;

      lastFrame = now;

      const pads = Array.from(
        navigator.getGamepads?.() ?? []
      );

      const available = pads.filter(
        (p): p is Gamepad =>
          !!p && p.connected && p.mapping === 'standard'
      );

      const pad =
        available.find(p => p.index === controllerIndex)
        ?? available[0];

      setConnected(!!pad);

      if (!pad) {
        controllerIndex = null;
        reset();
        return;
      }

      if (controllerIndex !== pad.index) {
        controllerIndex = pad.index;
        reset();
      }

      if (
        document.visibilityState !== 'visible' ||
        !document.hasFocus()
      ) {
        reset();
        return;
      }

      const pressed = (i: number) =>
        !!pad.buttons[i]?.pressed;

      const select = pressed(0);
      const back = pressed(1);
      const start = pressed(9);
      const inventory = pressed(3);

      const x = pad.axes[0] ?? 0;
      const y = pad.axes[1] ?? 0;
      const axis = Math.abs(x) > Math.abs(y) ? x : y;

      const threshold = stick === 0
        ? DEAD_ZONE
        : RELEASE_ZONE;

      stick = Math.abs(axis) >= threshold
        ? Math.sign(axis)
        : 0;

      const forward =
        pressed(13) || pressed(15) || pressed(5);

      const backward =
        pressed(12) || pressed(14) || pressed(4);

      let nextDirection = forward && backward
        ? 0
        : forward ? 1 : backward ? -1 : stick;

      // Require neutral input after connection or focus loss.
      if (!armed) {
        if (
          !select && !back && !start && !inventory &&
          !forward && !backward && stick === 0
        ) armed = true;
        return;
      }

      const selectEdge = select && !previousSelect;
      const backEdge = back && !previousBack;
      const startEdge = start && !previousStart;
      const inventoryEdge = inventory && !previousInventory;

      previousSelect = select;
      previousBack = back;
      previousStart = start;
      previousInventory = inventory;

      if (backEdge || selectEdge || startEdge || inventoryEdge) {
        callback.current(
          backEdge ? 'back'
            : startEdge ? 'start'
            : inventoryEdge ? 'inventory'
            : 'select'
        );
        reset();
        return;
      }

      const verticalDpad =
        Number(pressed(13)) - Number(pressed(12));

      const horizontalInput =
        pressed(14) || pressed(15) ||
        pressed(4) || pressed(5);

      if (
        verticalDpad !== 0 &&
        !horizontalInput
      ) {
        if (scrollCallback.current?.(
          verticalDpad * elapsed * 0.7
        )) {
          direction = 0;
          repeatAt = 0;
          return;
        }
      }

      if (
        !forward && !backward &&
        stick !== 0
      ) {
        const strength = Math.max(
          0,
          (Math.abs(y) - RELEASE_ZONE) /
            (1 - RELEASE_ZONE)
        );

        const delta =
          Math.sign(y) * strength * elapsed * 0.7;

        if (scrollCallback.current?.(
          Math.abs(y) >= Math.abs(x) ? delta : 0
        )) {
          nextDirection = 0;
        }
      }

      if (nextDirection === 0) {
        direction = 0;
        repeatAt = 0;
        return;
      }

      if (
        nextDirection !== direction ||
        (repeatEnabled.current && now >= repeatAt)
      ) {
        const first = nextDirection !== direction;
        direction = nextDirection;
        repeatAt = now + (
          first ? REPEAT_DELAY : REPEAT_INTERVAL
        );

        callback.current(
          direction > 0 ? 'next' : 'previous'
        );
      }
    }

    window.addEventListener('blur', reset);
    document.addEventListener('visibilitychange', reset);

    frame = requestAnimationFrame(poll);

    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('blur', reset);
      document.removeEventListener('visibilitychange', reset);
    };
  }, []);

  return connected;
}
