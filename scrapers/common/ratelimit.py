"""Rate limiting: токен-бакет на провайдера + Retry-After (PLAN.md §5.1)."""

from __future__ import annotations

import time


class TokenBucket:
    """Классический токен-бакет: rate запросов/сек, capacity «берст»."""

    def __init__(self, rate: float, capacity: int = 1):
        if rate <= 0:
            raise ValueError("rate must be > 0")
        self.rate = rate
        self.capacity = capacity
        self._tokens = float(capacity)
        self._last = time.monotonic()

    def acquire(self) -> None:
        """Блокирует до появления токена."""
        while True:
            now = time.monotonic()
            self._tokens = min(self.capacity, self._tokens + (now - self._last) * self.rate)
            self._last = now
            if self._tokens >= 1:
                self._tokens -= 1
                return
            time.sleep((1 - self._tokens) / self.rate)


def wait_retry_after(status_code: int, retry_after_header: str | None) -> float:
    """Сколько ждать при 429/503: по заголовку Retry-After, иначе 60 с (§5.1)."""
    if status_code not in (429, 503):
        return 0.0
    if retry_after_header:
        try:
            return max(1.0, float(retry_after_header))
        except ValueError:
            pass
    return 60.0
