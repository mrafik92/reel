/**
 * "Click on the empty space closes" for a surface that sits in a wrapper (#373).
 *
 * The click counts only when the press and the release both land on the wrapper itself, with the
 * main button. A text selection dragged out of the surface presses inside and releases outside,
 * and a drag released over the empty space presses elsewhere: neither closes.
 */
export interface OutsideClick {
  onMouseDown: (e: PressEvent) => void;
  onClick: (e: PressEvent) => void;
}

/** The parts of a mouse event this needs (so tests don't need a DOM). */
export interface PressEvent {
  target: unknown;
  currentTarget: unknown;
  button: number;
}

export function outsideClick(onClose: () => void, enabled: () => boolean = () => true): OutsideClick {
  let pressedOutside = false;
  return {
    onMouseDown(e) {
      pressedOutside = e.button === 0 && e.target === e.currentTarget;
    },
    onClick(e) {
      const hit = pressedOutside && e.button === 0 && e.target === e.currentTarget;
      pressedOutside = false;
      if (hit && enabled()) onClose();
    },
  };
}
