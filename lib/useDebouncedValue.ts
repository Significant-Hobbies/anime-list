import { useEffect, useState } from 'react';

export function useDebouncedValue<T>(value: T, delayMs: number, resetKey?: string): T {
  const [settled, setSettled] = useState({ value, resetKey });

  useEffect(() => {
    if (settled.resetKey !== resetKey) {
      setSettled({ value, resetKey });
      return;
    }
    if (Object.is(settled.value, value)) return;
    const timeoutId = setTimeout(() => setSettled({ value, resetKey }), delayMs);
    return () => clearTimeout(timeoutId);
  }, [value, delayMs, resetKey, settled]);

  return settled.resetKey === resetKey ? settled.value : value;
}
