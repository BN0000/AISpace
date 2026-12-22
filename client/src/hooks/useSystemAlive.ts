import { useEffect, useRef, useState } from 'react';
import { useStore } from '../lib/state/store';
import { createSystemNotification } from '../lib/state/notifications';
import {
  checkSystemHealthDetailed, systemAliveState, SYSTEM_ALIVE_POLL_MS,
  type HealthResult, type ResourceHealth, type SystemAliveState,
} from '../lib/api/systemAlive';

/**
 * Polls the server's health check and combines it with the live-update
 * connection. When the system turns red it also sends one notification.
 */
export function useSystemAlive(): SystemAliveState {
  const realtimeConnected = useStore((state) => state.realtimeConnected);
  const [check, setCheck] = useState<{
    result: HealthResult | null; failures: number; lastOkAt: number | null; resources: ResourceHealth | null;
  }>({ result: null, failures: 0, lastOkAt: null, resources: null });
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    let cancelled = false;
    let inFlight = false;
    const run = async () => {
      if (inFlight) return;
      inFlight = true;
      const { result, resources } = await checkSystemHealthDetailed();
      inFlight = false;
      if (cancelled) return;
      const at = Date.now();
      setNow(at);
      setCheck((previous) => ({
        result,
        failures: result === 'unreachable' ? previous.failures + 1 : 0,
        lastOkAt: result === 'ok' ? at : previous.lastOkAt,
        resources: result === 'ok' ? resources : previous.resources,
      }));
    };
    const checkNow = () => {
      if (document.visibilityState !== 'hidden') void run();
    };

    void run();
    const timer = window.setInterval(checkNow, SYSTEM_ALIVE_POLL_MS);
    window.addEventListener('online', checkNow);
    window.addEventListener('focus', checkNow);
    document.addEventListener('visibilitychange', checkNow);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      window.removeEventListener('online', checkNow);
      window.removeEventListener('focus', checkNow);
      document.removeEventListener('visibilitychange', checkNow);
    };
  }, []);

  const state = systemAliveState({
    lastResult: check.result,
    consecutiveFailures: check.failures,
    realtimeConnected,
    lastOkAt: check.lastOkAt,
    now,
    resources: check.resources,
  });

  // Notify once per red spell; a new kind of red problem notifies again.
  const notified = useRef<string | null>(null);
  const redKey = state.level === 'down'
    ? 'down'
    : state.level === 'critical'
      ? `critical:${state.issues.filter((issue) => issue.level === 'critical').map((issue) => issue.id).join(',')}`
      : null;
  useEffect(() => {
    if (redKey === null) {
      if (state.level === 'alive') notified.current = null;
      return;
    }
    if (notified.current === redKey) return;
    notified.current = redKey;
    useStore.getState().enqueueNotification(createSystemNotification(state));
  }, [redKey]); // eslint-disable-line react-hooks/exhaustive-deps

  return state;
}
