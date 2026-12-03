import type { Notification } from "@zashiki/shared";
import { useCallback, useRef, useState } from "react";

import {
  type LocalNotice,
  replaceLocalNotice,
  clearLocalNotice as withoutLocalNotice,
} from "../state/local-notices.js";

export interface LocalNotices {
  localNotices: readonly Notification[];
  showLocalNotice(key: string, notice: LocalNotice): void;
  clearLocalNotice(key: string): void;
}

/** Toasts this window raises on its own, for the shared Toaster (see `replaceLocalNotice`). */
export function useLocalNotices(): LocalNotices {
  const [localNotices, setLocalNotices] = useState<readonly Notification[]>([]);
  const seq = useRef(0);
  const showLocalNotice = useCallback(
    (key: string, notice: LocalNotice): void => {
      seq.current += 1;
      const id = seq.current;
      setLocalNotices((prev) =>
        replaceLocalNotice(prev, key, notice, id, Date.now()),
      );
    },
    [],
  );
  const clearLocalNotice = useCallback((key: string): void => {
    setLocalNotices((prev) => withoutLocalNotice(prev, key));
  }, []);
  return { localNotices, showLocalNotice, clearLocalNotice };
}
