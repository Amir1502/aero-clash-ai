"""Read the battle timer, on every frame.

The top-right corner of a battle shows "Time left:" above the minutes and
seconds, or, once regulation time runs out with the towers level, a red box
with "Overtime" above them. A small CNN reads the crop (see digit_model) as
"m:ss", with a "+" in front in overtime.

If the timer can't be read (covered, or not a battle), the last reading
stands. Until the first reading of a battle, the time left is
``UNKNOWN_TIME``.
"""

import os
import re

import numpy as np

from clashroyalebuildabot.constants.paths import MODELS_DIR
from clashroyalebuildabot.constants.screenshot import TIMER_BOX
from clashroyalebuildabot.detectors import digit_model
from clashroyalebuildabot.game.timer import Timer
from clashroyalebuildabot.utils.image import crop

MODEL_PATH = os.path.join(MODELS_DIR, "timer_digits.xml")
# The model's characters: a "+" leads in overtime.
CHARS = "0123456789:+"
_TIME = re.compile(r"(\+?)(\d):([0-5]\d)")
TIMER_SHIFT_OFFSETS = (0, -8, -16, -24, -28, -31, 8, 16)


def _shifted_timer_box(dy: int, height: int = 652) -> tuple[int, int, int, int]:
    if dy == 0:
        return TIMER_BOX
    left, top, right, bottom = TIMER_BOX
    bh = bottom - top
    new_top = min(max(0, top + dy), max(0, height - bh))
    return (left, new_top, right, min(height, new_top + bh))


def read_timer_scored(
    model: digit_model.DigitModel, image: np.ndarray
) -> tuple[Timer | None, float]:
    """Read the timer at dy=0 first, falling back to shifted crops if needed."""
    ((text, conf),) = model.read_scored([crop(image, TIMER_BOX)])
    timer = parse(text)
    if timer is not None and conf >= 0.90:
        return timer, conf

    best_timer: Timer | None = timer
    best_conf: float = conf if timer is not None else 0.0
    extra_crops = [
        crop(image, _shifted_timer_box(dy, image.shape[0]))
        for dy in TIMER_SHIFT_OFFSETS[1:]
    ]
    for t_txt, t_conf in model.read_scored(extra_crops):
        parsed = parse(t_txt)
        if parsed is not None and t_conf > best_conf:
            best_timer = parsed
            best_conf = t_conf
    return best_timer, best_conf


def parse(text: str | None) -> Timer | None:
    """The Timer that "m:ss" or "+m:ss" stands for, or None."""
    match = _TIME.fullmatch(text or "")
    if match is None:
        return None
    overtime, minutes, seconds = match.groups()
    return Timer(
        time_left=int(minutes) * 60 + int(seconds), overtime=bool(overtime)
    )


class TimerReader:
    def __init__(self, model_path: str = MODEL_PATH) -> None:
        self._model = digit_model.load(model_path, CHARS)
        self._timer = Timer()

    def run(self, image: np.ndarray) -> Timer:
        """Read the timer in this frame; keep the last reading if it can't
        be read."""
        timer, _conf = read_timer_scored(self._model, image)
        if timer is not None:
            self._timer = timer
        return self._timer

    def record(self, timer: Timer) -> Timer:
        """Store a timer already read from this frame."""
        self._timer = timer
        return self._timer

    def latest(self) -> Timer:
        """The latest reading, without reading a frame."""
        return self._timer

    def reset(self) -> None:
        """Forget the reading, ready for the next battle."""
        self._timer = Timer()
